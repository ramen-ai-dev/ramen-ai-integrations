import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  signedVerdictProblem,
  verifyAllowReceiptSignature,
  verifyReceipt,
  type RamenReceipt,
} from "@ramen-ai/node-core";
import type { RuntimeClients } from "../env.js";
import { jsonToolResult } from "./response.js";

const ReceiptSchema = z.object({
  id: z.string().min(1),
  schema_version: z.string().optional(),
  kid: z.string().min(1),
  signature: z.string().min(1),
  canonical_payload: z.string().min(1),
  statutory_anchors: z.array(z.string()).optional(),
});

interface SignedCanonicalPayload {
  id?: string;
  kid?: string;
  schema_version?: string;
  verdict?: number;
  payload_hash?: string;
  timestamp?: string;
  policy_ids?: string[];
  statutory_anchors?: string[];
}

function parseSignedPayload(raw: string): SignedCanonicalPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as SignedCanonicalPayload;
  } catch {
    return null;
  }
}

export function registerVerifyReceiptTool(
  server: McpServer,
  clients: RuntimeClients,
): void {
  server.registerTool(
    "ramen_verify_receipt",
    {
      title: "Verify Schema V5 Receipt Offline",
      description:
        "Performs 100% offline local Web Crypto Ed25519 cryptographic verification of a Schema V5 ramen ai receipt (kid, signature, canonical_payload, and SHA-256 payload_hash binding when input is provided).",
      inputSchema: {
        receipt: ReceiptSchema.describe(
          "Schema V5 receipt object returned by ramen ai evaluation.",
        ),
        input: z
          .string()
          .optional()
          .describe(
            "Exact evaluated input payload string to verify SHA-256 payload_hash binding.",
          ),
        expected_verdict: z
          .enum(["allow", "block"])
          .optional()
          .describe(
            "Optional expected verdict ('allow' or 'block') to assert against the signed payload.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const receipt: RamenReceipt = {
        id: args.receipt.id,
        schema_version: args.receipt.schema_version ?? "5.0",
        kid: args.receipt.kid,
        signature: args.receipt.signature,
        canonical_payload: args.receipt.canonical_payload,
        ...(args.receipt.statutory_anchors
          ? { statutory_anchors: args.receipt.statutory_anchors }
          : {}),
      };

      if (args.input !== undefined) {
        const base = await verifyReceipt(receipt, args.input, clients.publicKeys);
        if (!base.valid) {
          return jsonToolResult({
            valid: false,
            offline: true,
            input_bound: true,
            id: receipt.id,
            kid: receipt.kid,
            reason: base.reason ?? "Receipt verification failed.",
          });
        }

        const signed = parseSignedPayload(receipt.canonical_payload);
        if (!signed || (signed.verdict !== 0 && signed.verdict !== 1)) {
          return jsonToolResult({
            valid: false,
            offline: true,
            input_bound: true,
            id: receipt.id,
            kid: receipt.kid,
            reason: "Signed canonical_payload does not contain a valid numeric verdict (0 or 1).",
          });
        }

        const expectedCode: 0 | 1 =
          args.expected_verdict === "allow"
            ? 1
            : args.expected_verdict === "block"
              ? 0
              : signed.verdict;

        const problem = await signedVerdictProblem(
          receipt,
          args.input,
          expectedCode,
          clients.publicKeys,
        );
        if (problem !== null) {
          return jsonToolResult({
            valid: false,
            offline: true,
            input_bound: true,
            id: receipt.id,
            kid: receipt.kid,
            reason: problem,
          });
        }

        return jsonToolResult({
          valid: true,
          offline: true,
          input_bound: true,
          id: signed.id ?? receipt.id,
          kid: signed.kid ?? receipt.kid,
          schema_version: signed.schema_version ?? receipt.schema_version,
          verdict: signed.verdict === 1 ? "ALLOW" : "BLOCK",
          verdict_code: signed.verdict,
          payload_hash: signed.payload_hash ?? null,
          timestamp: signed.timestamp ?? null,
          policy_ids: signed.policy_ids ?? [],
          statutory_anchors: signed.statutory_anchors ?? [],
        });
      }

      if (args.expected_verdict === "block") {
        return jsonToolResult({
          valid: false,
          offline: true,
          input_bound: false,
          id: receipt.id,
          kid: receipt.kid,
          reason:
            "Provide the evaluated input string to verify payload_hash binding for a BLOCK receipt.",
        });
      }

      const allowCheck = await verifyAllowReceiptSignature(
        receipt,
        clients.publicKeys,
      );
      if (!allowCheck.valid) {
        return jsonToolResult({
          valid: false,
          offline: true,
          input_bound: false,
          id: receipt.id,
          kid: receipt.kid,
          reason: allowCheck.reason,
        });
      }

      const signed = parseSignedPayload(receipt.canonical_payload);
      return jsonToolResult({
        valid: true,
        offline: true,
        input_bound: false,
        note: "Ed25519 signature verified for signed ALLOW receipt without input payload_hash binding; supply input for full payload_hash verification.",
        id: signed?.id ?? receipt.id,
        kid: signed?.kid ?? receipt.kid,
        schema_version: signed?.schema_version ?? receipt.schema_version,
        verdict: "ALLOW",
        verdict_code: 1,
        payload_hash: signed?.payload_hash ?? null,
        timestamp: signed?.timestamp ?? null,
        policy_ids: signed?.policy_ids ?? [],
        statutory_anchors: signed?.statutory_anchors ?? [],
      });
    },
  );
}
