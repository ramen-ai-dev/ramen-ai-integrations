/**
 * Shared verdict normalization for `RamenClient` and `RamenTrialClient`.
 *
 * Verifies the Schema V5 receipt against the response and the evaluated input,
 * then shapes the {@link ComplianceVerdict}. One implementation backs both
 * the authenticated and the public trial evaluation paths.
 */

import type { ComplianceVerdict, EvaluationResponse, RamenReceipt } from "./types.js";
import { signedVerdictProblem } from "./verifier.js";

/** Verify the receipt (if present) and shape the normalized verdict. */
export async function normalizeEvaluation(
  data: EvaluationResponse,
  input: string,
  publicKeys: Record<string, string>,
): Promise<ComplianceVerdict> {
  const receipt: RamenReceipt | undefined = data.receipt;

  let receiptVerified = false;
  let receiptReason: string | undefined;
  if (receipt?.canonical_payload) {
    // The signed verdict must match the response's own `allowed`, and the
    // signed timestamp, policy ids and anchors must match the response.
    const problem = await signedVerdictProblem(receipt, input, data.allowed === true ? 1 : 0, publicKeys, {
      executedAt: data.executed_at,
      policyIds: data.policy_ids ?? [],
      statutoryAnchors: data.statutory_anchors ?? [],
    });
    receiptVerified = problem === null;
    receiptReason = problem ?? undefined;
  }

  const steeringParts: string[] = [];
  // Guard against a malformed 200 body: these are typed as required arrays,
  // but the response is untrusted JSON, so default to [] before iterating.
  for (const v of data.total_violations ?? []) {
    if (v.recovery_instruction) steeringParts.push(v.recovery_instruction);
  }
  for (const r of data.results ?? []) {
    if (r.instruction) steeringParts.push(r.instruction);
  }

  return {
    allowed: data.allowed,
    steering: steeringParts.length ? steeringParts.join(" | ") : null,
    policyIds: data.policy_ids ?? [],
    statutoryAnchors: data.statutory_anchors ?? [],
    receipt,
    receiptVerified,
    receiptReason,
    receiptAlert: data.receipt_alert,
    data,
  };
}
