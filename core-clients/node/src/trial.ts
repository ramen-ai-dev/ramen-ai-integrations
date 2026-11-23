/**
 * RamenTrialClient: the public keyless trial (`POST /api/v1/paas/try`).
 *
 * The trial is an explicit opt-in. This client has no API key field, sends
 * only `Content-Type` and `Accept`, and never reads the environment, so it
 * cannot send credentials and a misconfigured paid key can never end up here.
 * Every success is verified locally against the pinned Schema V5 key and must
 * carry a `trial_<uuid>` receipt.
 */

import { TRIAL_MAX_BODY_BYTES, TRIAL_PATH } from "./constants.js";
import {
  RamenApiError,
  ReceiptVerificationError,
  RamenTrialError,
  TrialLimitError,
} from "./errors.js";
import { parseErrorBody, transportError } from "./http.js";
import type { EvaluationResponse, TrialQuota, TrialScope, TrialVerdict } from "./types.js";
import { normalizeEvaluation } from "./verdict.js";
import { AUDIT_PUBLIC_KEYS, isTrialReceiptId } from "./verifier.js";

const DEFAULT_BASE_URL = "https://api.ramenai.dev";
const KNOWN_SCOPES: readonly string[] = ["network", "asn", "global", "burst"];
/** Options that would carry credentials or request fields the trial rejects. */
const FORBIDDEN_OPTIONS = ["apiKey", "providerKey", "providerName", "headers", "policyIds", "context", "attestation"];

export interface RamenTrialClientOptions {
  baseUrl?: string;
  /** Override the pinned public-key map (for example test vectors). */
  publicKeys?: Record<string, string>;
  /** Injectable fetch for testing; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Request timeout in ms (default 30000). */
  timeoutMs?: number;
  /**
   * Fail closed: throw {@link ReceiptVerificationError} unless the response
   * carries a `trial_<uuid>` receipt that verifies against the response.
   * Default true.
   */
  requireVerifiedReceipt?: boolean;
}

export interface TryEvaluateOptions {
  /** Exactly one bundle slug. The server answers 403 for a slug outside the trial list. */
  bundleId: string;
}

function nonNegativeInt(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** Read the `X-Ramen-Trial-*` headers. Never throws; unusable values are left out. */
export function parseTrialQuota(headers: Headers): TrialQuota {
  const quota: TrialQuota = {};
  const limit = nonNegativeInt(headers.get("X-Ramen-Trial-Limit"));
  const remaining = nonNegativeInt(headers.get("X-Ramen-Trial-Remaining"));
  const reset = nonNegativeInt(headers.get("X-Ramen-Trial-Reset"));
  if (limit !== undefined) quota.limit = limit;
  if (remaining !== undefined) quota.remaining = remaining;
  if (reset !== undefined) quota.resetEpochSeconds = reset;
  return quota;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function trialErrorFrom(res: Response, text: string): RamenTrialError {
  const parsed = parseErrorBody(text, res.status, res.statusText);
  const quota = parseTrialQuota(res.headers);
  const retryAfter = parseRetryAfter(res.headers.get("Retry-After"));
  const message = `try failed: ${parsed.message}`;
  if (res.status !== 429) {
    return new RamenTrialError(res.status, parsed.code, message, parsed.details, quota, retryAfter);
  }
  const details = isRecord(parsed.details) ? parsed.details : {};
  const headerScope = res.headers.get("X-Ramen-Trial-Scope")?.trim().toLowerCase();
  const detailScope = typeof details.scope === "string" ? details.scope.toLowerCase() : undefined;
  const raw = [headerScope, detailScope].find((s) => s !== undefined && KNOWN_SCOPES.includes(s));
  const scope = (raw ?? "unknown") as TrialScope;
  const detailReset = typeof details.reset_epoch_seconds === "number" ? details.reset_epoch_seconds : undefined;
  const signupUrl = typeof details.signup_url === "string" ? details.signup_url : undefined;
  return new TrialLimitError(
    parsed.code,
    message,
    parsed.details,
    quota,
    scope,
    retryAfter,
    quota.resetEpochSeconds ?? detailReset,
    signupUrl,
  );
}

export class RamenTrialClient {
  private readonly baseUrl: string;
  private readonly publicKeys: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly requireVerifiedReceipt: boolean;

  constructor(opts: RamenTrialClientOptions = {}) {
    const given = FORBIDDEN_OPTIONS.filter((key) => (opts as Record<string, unknown>)[key] !== undefined);
    if (given.length > 0) {
      throw new TypeError(
        `RamenTrialClient does not accept ${given.join(", ")}: the public trial sends no credentials and only "input" and "bundle_ids". Use RamenClient for authenticated evaluations.`,
      );
    }
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.publicKeys = opts.publicKeys ?? AUDIT_PUBLIC_KEYS;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.requireVerifiedReceipt = opts.requireVerifiedReceipt ?? true;
    if (typeof this.fetchImpl !== "function") {
      throw new Error("No fetch implementation available; pass opts.fetchImpl");
    }
  }

  /**
   * Evaluate `input` against one public trial bundle and return a verified
   * verdict plus the caller's remaining daily allowance.
   *
   * Fail-closed: any thrown error means the input was not approved. Local
   * validation errors (`TypeError`, `RangeError`) are thrown before any
   * request. Server rejections throw {@link RamenTrialError}, and a 429 throws
   * {@link TrialLimitError}. There is no retry and no fallback to an
   * authenticated evaluation.
   */
  async tryEvaluate(input: string, opts: TryEvaluateOptions): Promise<TrialVerdict> {
    if (typeof input !== "string" || input.trim().length === 0) {
      throw new TypeError("input must be a non-empty string");
    }
    const bundleId = (opts as { bundleId?: unknown } | undefined)?.bundleId;
    if (typeof bundleId !== "string" || bundleId.trim().length === 0) {
      throw new TypeError("bundleId must be a single non-empty string; the trial evaluates one bundle per request");
    }
    const body = JSON.stringify({ input, bundle_ids: [bundleId] });
    const bytes = new TextEncoder().encode(body).byteLength;
    if (bytes > TRIAL_MAX_BODY_BYTES) {
      throw new RangeError(
        `trial request body is ${bytes} bytes; the limit is ${TRIAL_MAX_BODY_BYTES}. Shorten the input or use an API key.`,
      );
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${TRIAL_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body,
        signal: controller.signal,
      });
      text = await res.text();
    } catch (error) {
      throw transportError(error, timedOut);
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) throw trialErrorFrom(res, text);

    let envelope: unknown;
    try {
      envelope = JSON.parse(text);
    } catch (error) {
      throw new RamenApiError(res.status, "INVALID_RESPONSE", "try response was not valid JSON", undefined, error);
    }
    const data = isRecord(envelope) && isRecord(envelope.data) ? (envelope.data as unknown as EvaluationResponse) : undefined;
    if (!data) throw new RamenApiError(res.status, "INVALID_RESPONSE", "try response missing data envelope");

    const base = await normalizeEvaluation(data, input, this.publicKeys);
    let verdict: TrialVerdict = { ...base, trial: parseTrialQuota(res.headers) };
    if (verdict.receiptVerified && !isTrialReceiptId(verdict.receipt?.id)) {
      verdict = {
        ...verdict,
        receiptVerified: false,
        receiptReason: "trial response carried a receipt id that is not trial_<uuid>",
      };
    }
    if (this.requireVerifiedReceipt && !verdict.receiptVerified) {
      throw new ReceiptVerificationError(
        verdict.receiptReason ?? verdict.receiptAlert ?? "no Schema V5 receipt was returned",
        verdict,
      );
    }
    return verdict;
  }
}

/** One-shot trial evaluation with a default {@link RamenTrialClient}. */
export async function tryEvaluate(
  input: string,
  opts: TryEvaluateOptions & RamenTrialClientOptions,
): Promise<TrialVerdict> {
  const { bundleId, ...clientOptions } = opts;
  return new RamenTrialClient(clientOptions).tryEvaluate(input, { bundleId });
}
