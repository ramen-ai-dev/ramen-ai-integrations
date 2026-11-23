/**
 * Typed errors for the evaluation, ledger, bundle and Memory Mesh clients.
 *
 * Governed generation keeps its own exception types
 * (`GovernedGenerationException`, `GovernanceDeniedException`).
 */
import type { ComplianceVerdict, TrialQuota, TrialScope } from "./types.js";

/**
 * An API, transport, or response-shape failure.
 *
 * `status` is the HTTP status, or `null` when no response was received.
 * `code` is the server's error code (for example `AUTHORIZATION_REQUIRED`),
 * or one of `TRANSPORT_TIMEOUT`, `TRANSPORT_ERROR`, `INVALID_RESPONSE`, or
 * `HTTP_<status>` when the body carried no code.
 */
export class RamenApiError extends Error {
  readonly status: number | null;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number | null, code: string, message: string, details?: unknown, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "RamenApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Thrown when `requireVerifiedReceipt` is enabled and the evaluation response
 * carries no receipt, or a receipt that does not verify against the signed
 * verdict. Treat it as a denial.
 */
export class ReceiptVerificationError extends Error {
  readonly reason: string;
  /** The unverified verdict. Never act on `verdict.allowed`. */
  readonly verdict: ComplianceVerdict;

  constructor(reason: string, verdict: ComplianceVerdict) {
    super(`Receipt verification failed: ${reason}`);
    this.name = "ReceiptVerificationError";
    this.reason = reason;
    this.verdict = verdict;
  }
}

/**
 * A non-success response from the public trial (`POST /api/v1/paas/try`).
 *
 * Extends {@link RamenApiError}, so `instanceof RamenApiError` keeps working.
 * `code` is the server's trial code, for example `TRIAL_PAYLOAD_TOO_LARGE`,
 * `TRIAL_BUNDLE_NOT_ALLOWED` or `TRIAL_UNAVAILABLE`.
 */
export class RamenTrialError extends RamenApiError {
  /** The `X-Ramen-Trial-*` allowance at the time of the response. */
  readonly quota: TrialQuota;
  /** Seconds to wait, from `Retry-After`, when the server sent it. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: number | null,
    code: string,
    message: string,
    details: unknown,
    quota: TrialQuota,
    retryAfterSeconds?: number,
  ) {
    super(status, code, message, details);
    this.name = "RamenTrialError";
    this.quota = quota;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** HTTP 429 from the public trial: the daily allowance for `scope` is used up. */
export class TrialLimitError extends RamenTrialError {
  readonly scope: TrialScope;
  /** Epoch seconds of the next 00:00 UTC reset, when the server reported it. */
  readonly resetEpochSeconds: number | undefined;
  /** Where to create an account, from the server's `details.signup_url`. */
  readonly signupUrl: string | undefined;

  constructor(
    code: string,
    message: string,
    details: unknown,
    quota: TrialQuota,
    scope: TrialScope,
    retryAfterSeconds: number | undefined,
    resetEpochSeconds: number | undefined,
    signupUrl: string | undefined,
  ) {
    super(429, code, message, details, quota, retryAfterSeconds);
    this.name = "TrialLimitError";
    this.scope = scope;
    this.resetEpochSeconds = resetEpochSeconds;
    this.signupUrl = signupUrl;
  }
}
