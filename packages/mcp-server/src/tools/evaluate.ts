import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  RamenApiError,
  RamenTrialError,
  ReceiptVerificationError,
  TRIAL_MAX_BODY_BYTES,
  TrialLimitError,
  signedVerdictProblem,
  type ComplianceVerdict,
} from "@ramen-ai/node-core";
import {
  ALL_BUNDLE_IDS,
  TRIAL_SUPPORTED_BUNDLE_IDS,
  getBundleEntry,
  type BundleCatalogEntry,
} from "../catalog.js";
import type { RuntimeClients } from "../env.js";
import { runPrivacyPrecheck, type PrivacyPrecheckResult } from "../privacy.js";
import { jsonToolResult } from "./response.js";

function serializePayload(value: string | Record<string, unknown>): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

async function verifyReturnedReceipt(
  verdict: ComplianceVerdict,
  serializedInput: string,
  publicKeys: Record<string, string>,
): Promise<string | null> {
  if (!verdict.receipt) {
    return verdict.receiptAlert ?? "No Schema V5 receipt was returned.";
  }
  if (!verdict.receiptVerified) {
    return verdict.receiptReason ?? "Receipt signature or payload_hash failed verification.";
  }
  return signedVerdictProblem(
    verdict.receipt,
    serializedInput,
    verdict.allowed ? 1 : 0,
    publicKeys,
    {
      executedAt: verdict.data.executed_at,
      policyIds: verdict.policyIds,
      statutoryAnchors: verdict.statutoryAnchors,
    },
  );
}

function formatEvaluationError(
  err: unknown,
  mode: "keyless_trial" | "keyed",
  bundleId: string,
  privacyPrecheck?: PrivacyPrecheckResult,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    mode,
    bundle_id: bundleId,
    allowed: false,
    verdict: "BLOCK",
    receipt_verified: false,
    ...(privacyPrecheck ? { privacy_precheck: privacyPrecheck } : {}),
  };

  if (err instanceof TrialLimitError) {
    return {
      ...base,
      error_code: err.code,
      status: err.status,
      scope: err.scope,
      message: `Keyless trial limit reached (${err.scope}). Set RAMEN_API_KEY for authenticated evaluations.`,
      trial_quota: err.quota,
      ...(err.retryAfterSeconds !== undefined
        ? { retry_after_seconds: err.retryAfterSeconds }
        : {}),
      ...(err.resetEpochSeconds !== undefined
        ? { reset_epoch_seconds: err.resetEpochSeconds }
        : {}),
    };
  }
  if (err instanceof RamenTrialError) {
    return {
      ...base,
      error_code: err.code,
      status: err.status,
      message: err.message,
      trial_quota: err.quota,
    };
  }
  if (err instanceof ReceiptVerificationError) {
    return {
      ...base,
      error_code: "RECEIPT_VERIFICATION_FAILED",
      message: err.reason,
    };
  }
  if (err instanceof RamenApiError) {
    return {
      ...base,
      error_code: err.code,
      status: err.status,
      message: err.message,
    };
  }
  if (err instanceof RangeError) {
    return {
      ...base,
      error_code: "TRIAL_PAYLOAD_TOO_LARGE",
      message: err.message,
    };
  }
  return {
    ...base,
    error_code: "EVALUATION_FAILED",
    message: err instanceof Error ? err.message : "Evaluation could not complete.",
  };
}

function buildSuccessPayload(params: {
  mode: "keyless_trial" | "keyed";
  bundle: BundleCatalogEntry;
  verdict: ComplianceVerdict;
  evaluatedPayload: string;
  trialQuota?: Record<string, unknown>;
  privacyPrecheck?: PrivacyPrecheckResult;
}): Record<string, unknown> {
  const { mode, bundle, verdict, evaluatedPayload, trialQuota, privacyPrecheck } = params;
  return {
    mode,
    bundle_id: bundle.bundle_id,
    allowed: verdict.allowed,
    verdict: verdict.allowed ? "ALLOW" : "BLOCK",
    steering_directive: verdict.steering,
    statutory_anchors: verdict.statutoryAnchors,
    policy_ids: verdict.policyIds,
    receipt_verified: verdict.receiptVerified,
    receipt: verdict.receipt ?? null,
    evaluated_payload: evaluatedPayload,
    ...(trialQuota ? { trial_quota: trialQuota } : {}),
    ...(privacyPrecheck ? { privacy_precheck: privacyPrecheck } : {}),
    ...(bundle.scope_disclaimer ? { scope_disclaimer: bundle.scope_disclaimer } : {}),
  };
}

export function registerEvaluationTools(
  server: McpServer,
  clients: RuntimeClients,
): void {
  server.registerTool(
    "ramen_test_payload",
    {
      title: "Test Structured Payload",
      description:
        "Evaluates a sample structured payload via keyless POST /api/v1/paas/try (<= 2,048 bytes, trial-enabled bundles) when RAMEN_API_KEY is unset, or via authenticated POST /api/v1/paas/evaluate when RAMEN_API_KEY is configured.",
      inputSchema: {
        bundle_id: z
          .string()
          .min(1)
          .describe("Live ramen ai vertical bundle slug."),
        payload: z
          .union([z.string().min(1), z.record(z.string(), z.unknown())])
          .describe("Structured action payload object or text string to evaluate."),
        context: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            "Optional string key-value metadata (supported in keyed mode only).",
          ),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      const bundle = getBundleEntry(args.bundle_id);
      if (!bundle) {
        return jsonToolResult(
          {
            allowed: false,
            verdict: "BLOCK",
            error_code: "UNKNOWN_BUNDLE",
            message: `Unknown bundle_id '${args.bundle_id}'. Valid live bundles: ${ALL_BUNDLE_IDS.join(", ")}.`,
          },
          true,
        );
      }

      if (clients.config.baseUrlError) {
        return jsonToolResult(
          {
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            error_code: "INVALID_BASE_URL",
            message: clients.config.baseUrlError,
          },
          true,
        );
      }

      if (clients.config.mode === "invalid_key") {
        return jsonToolResult(
          {
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            error_code: "INVALID_API_KEY",
            message: clients.config.apiKeyError,
          },
          true,
        );
      }

      const serialized = serializePayload(args.payload);
      if (serialized.trim().length === 0) {
        return jsonToolResult(
          {
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            error_code: "EMPTY_PAYLOAD",
            message: "payload must be non-empty.",
          },
          true,
        );
      }

      if (clients.config.mode === "keyless") {
        if (!bundle.keyless_trial_supported) {
          return jsonToolResult(
            {
              mode: "keyless_trial",
              bundle_id: bundle.bundle_id,
              allowed: false,
              verdict: "BLOCK",
              error_code: "KEYED_BUNDLE_REQUIRED",
              message: `Bundle '${bundle.bundle_id}' (${bundle.access_tier}) requires RAMEN_API_KEY and is not available on keyless /api/v1/paas/try. Keyless trial bundles: ${TRIAL_SUPPORTED_BUNDLE_IDS.join(", ")}.`,
            },
            true,
          );
        }

        if (args.context && Object.keys(args.context).length > 0) {
          return jsonToolResult(
            {
              mode: "keyless_trial",
              bundle_id: bundle.bundle_id,
              allowed: false,
              verdict: "BLOCK",
              error_code: "TRIAL_CONTEXT_UNSUPPORTED",
              message:
                "Keyless /api/v1/paas/try does not accept context metadata. Omit context or set RAMEN_API_KEY.",
            },
            true,
          );
        }

        const wireBytes = Buffer.byteLength(
          JSON.stringify({ input: serialized, bundle_ids: [bundle.bundle_id] }),
          "utf8",
        );
        if (wireBytes > TRIAL_MAX_BODY_BYTES) {
          return jsonToolResult(
            {
              mode: "keyless_trial",
              bundle_id: bundle.bundle_id,
              allowed: false,
              verdict: "BLOCK",
              error_code: "TRIAL_PAYLOAD_TOO_LARGE",
              message: `Keyless trial request body is ${wireBytes} bytes (limit ${TRIAL_MAX_BODY_BYTES} bytes). Shorten the payload or set RAMEN_API_KEY.`,
            },
            true,
          );
        }

        try {
          const verdict = await clients.trialClient.tryEvaluate(serialized, {
            bundleId: bundle.bundle_id,
          });
          const problem = await verifyReturnedReceipt(
            verdict,
            serialized,
            clients.publicKeys,
          );
          if (problem !== null) {
            return jsonToolResult(
              {
                mode: "keyless_trial",
                bundle_id: bundle.bundle_id,
                allowed: false,
                verdict: "BLOCK",
                receipt_verified: false,
                error_code: "RECEIPT_VERIFICATION_FAILED",
                message: problem,
              },
              true,
            );
          }
          return jsonToolResult(
            buildSuccessPayload({
              mode: "keyless_trial",
              bundle,
              verdict,
              evaluatedPayload: serialized,
              trialQuota: verdict.trial as Record<string, unknown>,
            }),
          );
        } catch (err) {
          return jsonToolResult(
            formatEvaluationError(err, "keyless_trial", bundle.bundle_id),
            true,
          );
        }
      }

      if (!clients.keyedClient) {
        return jsonToolResult(
          {
            mode: "keyed",
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            error_code: "CLIENT_UNAVAILABLE",
            message: "Authenticated client is not initialized.",
          },
          true,
        );
      }

      try {
        const verdict = await clients.keyedClient.evaluateCompliance(serialized, {
          bundleIds: [bundle.bundle_id],
          ...(args.context ? { context: args.context } : {}),
        });
        const problem = await verifyReturnedReceipt(
          verdict,
          serialized,
          clients.publicKeys,
        );
        if (problem !== null) {
          return jsonToolResult(
            {
              mode: "keyed",
              bundle_id: bundle.bundle_id,
              allowed: false,
              verdict: "BLOCK",
              receipt_verified: false,
              error_code: "RECEIPT_VERIFICATION_FAILED",
              message: problem,
            },
            true,
          );
        }
        return jsonToolResult(
          buildSuccessPayload({
            mode: "keyed",
            bundle,
            verdict,
            evaluatedPayload: serialized,
          }),
        );
      } catch (err) {
        return jsonToolResult(
          formatEvaluationError(err, "keyed", bundle.bundle_id),
          true,
        );
      }
    },
  );

  server.registerTool(
    "ramen_evaluate_action",
    {
      title: "Evaluate Governed Action (Keyed)",
      description:
        "Evaluates a structured action payload against any of the 9 live ramen ai vertical bundles via authenticated POST /api/v1/paas/evaluate with fail-closed Schema V5 Ed25519 receipt verification and optional Layer 1 local Safe Harbor PHI and legal privilege pre-checks (returning categories and field paths only). Strictly requires RAMEN_API_KEY.",
      inputSchema: {
        bundle_id: z
          .string()
          .min(1)
          .describe("Target live ramen ai vertical bundle slug."),
        action: z
          .union([z.string().min(1), z.record(z.string(), z.unknown())])
          .describe("Structured tool action object or action description string."),
        context: z
          .record(z.string(), z.string())
          .optional()
          .describe("Optional string key-value evaluation context metadata."),
        privacy_precheck: z
          .boolean()
          .optional()
          .describe(
            "When true, runs Layer 1 local Safe Harbor PHI and legal privilege marker checks and returns categories and field paths only (never raw snippets).",
          ),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      const bundle = getBundleEntry(args.bundle_id);
      if (!bundle) {
        return jsonToolResult(
          {
            allowed: false,
            verdict: "BLOCK",
            error_code: "UNKNOWN_BUNDLE",
            message: `Unknown bundle_id '${args.bundle_id}'. Valid live bundles: ${ALL_BUNDLE_IDS.join(", ")}.`,
          },
          true,
        );
      }

      if (clients.config.baseUrlError) {
        return jsonToolResult(
          {
            mode: "keyed",
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            error_code: "INVALID_BASE_URL",
            message: clients.config.baseUrlError,
          },
          true,
        );
      }

      if (clients.config.mode === "keyless") {
        return jsonToolResult(
          {
            mode: "keyless",
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            receipt_verified: false,
            error_code: "API_KEY_REQUIRED",
            message:
              "RAMEN_API_KEY is required for ramen_evaluate_action so governance actions never downgrade to keyless trial receipts. Set RAMEN_API_KEY in the process environment, or use ramen_test_payload for keyless trial evaluation on supported bundles.",
          },
          true,
        );
      }

      if (clients.config.mode === "invalid_key" || !clients.keyedClient) {
        return jsonToolResult(
          {
            mode: "invalid_key",
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            receipt_verified: false,
            error_code: "INVALID_API_KEY",
            message:
              clients.config.apiKeyError ??
              "RAMEN_API_KEY is invalid. Provide a valid ramen ai API key.",
          },
          true,
        );
      }

      const serialized = serializePayload(args.action);
      if (serialized.trim().length === 0) {
        return jsonToolResult(
          {
            mode: "keyed",
            bundle_id: bundle.bundle_id,
            allowed: false,
            verdict: "BLOCK",
            receipt_verified: false,
            error_code: "EMPTY_ACTION",
            message: "action must be non-empty.",
          },
          true,
        );
      }

      const privacyPrecheck = args.privacy_precheck
        ? runPrivacyPrecheck(args.action, "action")
        : undefined;

      try {
        const verdict = await clients.keyedClient.evaluateCompliance(serialized, {
          bundleIds: [bundle.bundle_id],
          ...(args.context ? { context: args.context } : {}),
        });
        const problem = await verifyReturnedReceipt(
          verdict,
          serialized,
          clients.publicKeys,
        );
        if (problem !== null) {
          return jsonToolResult(
            {
              mode: "keyed",
              bundle_id: bundle.bundle_id,
              allowed: false,
              verdict: "BLOCK",
              receipt_verified: false,
              error_code: "RECEIPT_VERIFICATION_FAILED",
              message: problem,
              ...(privacyPrecheck ? { privacy_precheck: privacyPrecheck } : {}),
            },
            true,
          );
        }

        return jsonToolResult(
          buildSuccessPayload({
            mode: "keyed",
            bundle,
            verdict,
            evaluatedPayload: serialized,
            ...(privacyPrecheck ? { privacyPrecheck } : {}),
          }),
        );
      } catch (err) {
        return jsonToolResult(
          formatEvaluationError(err, "keyed", bundle.bundle_id, privacyPrecheck),
          true,
        );
      }
    },
  );
}
