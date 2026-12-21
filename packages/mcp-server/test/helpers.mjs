import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createRamenMcpServer } from "../dist/index.js";

export async function generateTestKeyPair(kid = "ramen_test_pk_v1") {
  const keyPair = await crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"],
  );
  const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  const publicKeyB64 = Buffer.from(spki).toString("base64");
  return {
    kid,
    privateKey: keyPair.privateKey,
    publicKeyB64,
    publicKeys: { [kid]: publicKeyB64 },
  };
}

export async function signV5Receipt({
  keyPair,
  input,
  verdict,
  id = "rcpt_00000000-0000-4000-8000-000000000001",
  executedAt = "2026-12-21T08:00:00.000Z",
  policyIds = ["11111111-1111-4111-8111-111111111111"],
  statutoryAnchors = ["TEST-ANCHOR-01"],
}) {
  const payloadHash = createHash("sha256").update(input, "utf8").digest("hex");
  const canonicalPayload = JSON.stringify({
    schema_version: "5.0",
    id,
    kid: keyPair.kid,
    timestamp: executedAt,
    payload_hash: payloadHash,
    verdict,
    policy_ids: policyIds,
    statutory_anchors: statutoryAnchors,
  });
  const sigBuf = await crypto.subtle.sign(
    "Ed25519",
    keyPair.privateKey,
    new TextEncoder().encode(canonicalPayload),
  );
  const signature = Buffer.from(sigBuf).toString("base64url");
  return {
    id,
    schema_version: "5.0",
    kid: keyPair.kid,
    signature,
    canonical_payload: canonicalPayload,
    statutory_anchors: statutoryAnchors,
  };
}

export function buildEvaluateEnvelope({
  allowed,
  receipt,
  executedAt = "2026-12-21T08:00:00.000Z",
  policyIds = ["11111111-1111-4111-8111-111111111111"],
  statutoryAnchors = ["TEST-ANCHOR-01"],
  steering,
}) {
  const violations = allowed
    ? []
    : [
        {
          rule_id: "rule-001",
          rule_name: "invariant_check",
          rule_content: "Action must satisfy vertical invariants.",
          enforcement_level: "strict",
          reasoning: "Policy invariant not met.",
          recovery_instruction: steering ?? "Remediate missing authorization.",
        },
      ];
  return {
    data: {
      allowed,
      policy_ids: policyIds,
      policies_evaluated: policyIds.length,
      policies_passed: allowed ? policyIds.length : 0,
      policies_failed: allowed ? 0 : policyIds.length,
      policies_errored: 0,
      total_violations: violations,
      results: [
        {
          policy_id: policyIds[0],
          policy_name: "Test Policy",
          status: "fulfilled",
          allowed,
          violations,
          rules_checked: 1,
          statutory_anchors: statutoryAnchors,
        },
      ],
      execution_time_ms: 12,
      executed_at: executedAt,
      statutory_anchors: statutoryAnchors,
      ...(receipt ? { receipt } : {}),
    },
  };
}

export async function connectTestClient(serverOptions = {}) {
  const { server, clients } = createRamenMcpServer(serverOptions);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-harness", version: "0.1.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    client,
    server,
    clients,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

export function parseToolJson(callResult) {
  const first = callResult.content?.[0];
  if (!first || first.type !== "text") {
    throw new Error("Expected text content in MCP tool result.");
  }
  return JSON.parse(first.text);
}
