/**
 * Keyless trial: RamenFirewallBackend with `RamenClient.trial()`.
 *
 * A stub `fetch` and a throwaway Ed25519 key stand in for the API, so no
 * network access or API key is needed.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, it, expect } from "vitest";
import { RamenClient, RamenTrialClient, TrialLimitError } from "../src/index.js";
import { RamenFirewallBackend, GovernanceDenied } from "../src/firewall.js";

const BUNDLE = "ramen__shield_core_it";
const TRIAL_ID = "trial_b1d9c3e0-7a52-4f8c-9e21-0c4a6f7b2d18";
const POLICY_ID = "1006492f-db62-4f46-8775-48b966c5c956";
const EXECUTED_AT = "2026-11-23T10:00:00.000Z";
const QUOTA_HEADERS = {
  "X-Ramen-Trial-Limit": "10",
  "X-Ramen-Trial-Remaining": "9",
  "X-Ramen-Trial-Reset": "1795564800",
};

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const KEYS = { ramen_pk_v1: publicKey.export({ type: "spki", format: "der" }).toString("base64") };

function trialBody(input: string, allowed: boolean, steering = ""): unknown {
  const signed = {
    schema_version: "5.0",
    kid: "ramen_pk_v1",
    id: TRIAL_ID,
    timestamp: EXECUTED_AT,
    policy_ids: [POLICY_ID],
    payload_hash: createHash("sha256").update(input, "utf8").digest("hex"),
    verdict: allowed ? 1 : 0,
    reasoning: "",
    steering,
    statutory_anchors: [],
  };
  const canonical = JSON.stringify(signed);
  return {
    success: true,
    data: {
      allowed,
      policy_ids: [POLICY_ID],
      policies_evaluated: 1,
      policies_passed: allowed ? 1 : 0,
      policies_failed: allowed ? 0 : 1,
      policies_errored: 0,
      total_violations: [],
      results: steering ? [{ instruction: steering }] : [],
      execution_time_ms: 3,
      executed_at: EXECUTED_AT,
      statutory_anchors: [],
      receipt: {
        id: TRIAL_ID,
        schema_version: "5.0",
        kid: "ramen_pk_v1",
        signature: sign(null, Buffer.from(canonical, "utf8"), privateKey).toString("base64url"),
        canonical_payload: canonical,
      },
    },
  };
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: { input: string; bundle_ids: string[] };
}

function trialClient(respond?: (call: Call) => Response, allowed = true) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call: Call = {
      url: String(url),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init.body)),
    };
    calls.push(call);
    if (respond) return respond(call);
    return new Response(JSON.stringify(trialBody(call.body.input, allowed, allowed ? "" : "Do not run destructive commands.")), {
      status: 200,
      headers: { "Content-Type": "application/json", ...QUOTA_HEADERS },
    });
  }) as unknown as typeof fetch;
  return { client: RamenClient.trial({ fetchImpl, publicKeys: KEYS }), calls };
}

const limitResponse = () =>
  new Response(
    JSON.stringify({
      success: false,
      error: { code: "TRIAL_LIMIT_EXCEEDED", message: "used up", details: { scope: "network" } },
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        ...QUOTA_HEADERS,
        "X-Ramen-Trial-Remaining": "0",
        "X-Ramen-Trial-Scope": "network",
        "Retry-After": "3600",
      },
    },
  );

describe("RamenFirewallBackend with the keyless trial client", () => {
  it("re-exports the trial client from the plugin entry point", () => {
    expect(RamenClient.trial()).toBeInstanceOf(RamenTrialClient);
  });

  it("allows a verified trial ALLOW, sending only input and one bundle with no credentials", async () => {
    const { client, calls } = trialClient();
    const backend = new RamenFirewallBackend(client, { bundleIds: [BUNDLE] });
    const verdict = await backend.runFirewall("shell", { input: "ls -la" });
    expect(verdict.allowed).toBe(true);
    expect(verdict.receiptVerified).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.ramenai.dev/api/v1/paas/try");
    expect(calls[0]?.body).toEqual({ input: "ls -la", bundle_ids: [BUNDLE] });
    const headerNames = Object.keys(calls[0]?.headers ?? {}).map((h) => h.toLowerCase());
    expect(headerNames.sort()).toEqual(["accept", "content-type"]);
  });

  it("evaluateAction returns a deny outcome with the steering for a trial BLOCK", async () => {
    const { client } = trialClient(undefined, false);
    const backend = new RamenFirewallBackend(client, { bundleIds: [BUNDLE] });
    const outcome = await backend.evaluateAction("shell", { input: "rm -rf /" });
    expect(outcome.decision).toBe("deny");
    expect(outcome.reason).toBe("Do not run destructive commands.");
  });

  it("governAction never runs the action when the trial limit is reached", async () => {
    const { client } = trialClient(limitResponse);
    const backend = new RamenFirewallBackend(client, { bundleIds: [BUNDLE] });
    let ran = false;
    await expect(
      backend.governAction("shell", { input: "ls" }, () => {
        ran = true;
      }),
    ).rejects.toSatisfy((error: unknown) => error instanceof GovernanceDenied && error.failedClosed);
    expect(ran).toBe(false);
  });

  it("evaluateAction surfaces the typed trial error message when the limit is reached", async () => {
    const { client } = trialClient(limitResponse);
    const backend = new RamenFirewallBackend(client, { bundleIds: [BUNDLE] });
    const outcome = await backend.evaluateAction("shell", { input: "ls" });
    expect(outcome.decision).toBe("deny");
    expect(outcome.error).toContain("used up");
    await expect(client.tryEvaluate("ls", { bundleId: BUNDLE })).rejects.toBeInstanceOf(TrialLimitError);
  });

  it("denies an oversized input without making a request", async () => {
    const { client, calls } = trialClient();
    const backend = new RamenFirewallBackend(client, { bundleIds: [BUNDLE] });
    const outcome = await backend.evaluateAction("shell", { input: "x".repeat(3000) });
    expect(outcome.decision).toBe("deny");
    expect(calls).toHaveLength(0);
  });

  it("requires exactly one bundle and no policy ids", () => {
    const { client } = trialClient();
    expect(() => new RamenFirewallBackend(client, { bundleIds: [BUNDLE, "ramen__eu_ai_act_baseline"] })).toThrow(
      /exactly one/,
    );
    expect(() => new RamenFirewallBackend(client, { bundleIds: [BUNDLE], policyIds: [POLICY_ID] })).toThrow(
      /exactly one/,
    );
    expect(() => new RamenFirewallBackend(client, { policyIds: [POLICY_ID] })).toThrow(/exactly one/);
    expect(() => new RamenFirewallBackend(client, {})).toThrow(/requires bundleIds or policyIds/);
  });

  it("keeps the authenticated path for a RamenClient", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ success: true, data: { allowed: true, policy_ids: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const paid = new RamenClient({ apiKey: "ramen_ak_test", fetchImpl });
    const backend = new RamenFirewallBackend(paid, { bundleIds: [BUNDLE], requireVerifiedReceipt: false });
    await backend.runFirewall("shell", { input: "ls" });
    expect(calls[0]?.url).toBe("https://api.ramenai.dev/api/v1/paas/evaluate");
    expect(calls[0]?.headers.Authorization).toBe("Bearer ramen_ak_test");
  });
});
