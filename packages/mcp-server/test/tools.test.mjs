import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALL_BUNDLE_IDS,
  ALL_VERTICAL_IDS,
  TRIAL_SUPPORTED_BUNDLE_IDS,
} from "../dist/index.js";
import {
  buildEvaluateEnvelope,
  connectTestClient,
  generateTestKeyPair,
  parseToolJson,
  signV5Receipt,
} from "./helpers.mjs";

describe("MCP tool registration and Group A builder tools", () => {
  it("lists all 5 expected tools via tools/list", async () => {
    const ctx = await connectTestClient({ env: {} });
    try {
      const listed = await ctx.client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "ramen_evaluate_action",
        "ramen_list_verticals",
        "ramen_scaffold_module",
        "ramen_test_payload",
        "ramen_verify_receipt",
      ]);
    } finally {
      await ctx.close();
    }
  });

  it("ramen_list_verticals exposes all 7 verticals, 9 bundles, exact trial flags, and disclaimers", async () => {
    const ctx = await connectTestClient({ env: {} });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_list_verticals",
        arguments: { include_live_bundles: true },
      });
      assert.equal(res.isError, undefined);
      const body = parseToolJson(res);
      assert.equal(body.vertical_count, 7);
      assert.equal(body.bundle_count, 9);
      assert.equal(body.auth_mode, "keyless");
      assert.match(body.live_bundles_note, /RAMEN_API_KEY is not configured/);

      const allBundles = body.verticals.flatMap((v) => v.bundles);
      const keyedOnly = allBundles
        .filter((b) => !b.keyless_trial_supported)
        .map((b) => b.bundle_id)
        .sort();
      assert.deepEqual(keyedOnly, [
        "ramen__amr_navigation_invariance",
        "ramen__healthcare_clinical_ops_invariance",
        "ramen__legal_workflow_invariance",
      ]);

      const trialSupported = allBundles
        .filter((b) => b.keyless_trial_supported)
        .map((b) => b.bundle_id)
        .sort();
      assert.deepEqual(trialSupported, [...TRIAL_SUPPORTED_BUNDLE_IDS].sort());
      assert.equal(trialSupported.length, 6);

      const healthcare = body.verticals.find((v) => v.vertical === "healthcare");
      const legal = body.verticals.find((v) => v.vertical === "legal");
      assert.match(healthcare.scope_disclaimer, /non-diagnostic/i);
      assert.match(legal.scope_disclaimer, /non-advisory/i);
    } finally {
      await ctx.close();
    }
  });

  it("ramen_list_verticals queries GET /api/v1/safety/bundles when keyed and include_live_bundles is true", async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      return new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              id: "ramen__shield_core_it",
              name: "Shield Core IT",
              description: "Core IT",
              policy_ids: ["11111111-1111-4111-8111-111111111111"],
              policy_count: 1,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const ctx = await connectTestClient({
      env: { RAMEN_API_KEY: "ramen_ak_bundles_test" },
      fetchImpl,
    });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_list_verticals",
        arguments: { vertical: "agentic_security", include_live_bundles: true },
      });
      assert.equal(res.isError, undefined);
      const body = parseToolJson(res);
      assert.equal(body.auth_mode, "keyed");
      assert.equal(body.vertical_count, 1);
      assert.equal(body.live_bundles.length, 1);
      assert.equal(urls[0], "https://api.ramenai.dev/api/v1/safety/bundles");
    } finally {
      await ctx.close();
    }
  });

  it("ramen_scaffold_module generates clean Python and TypeScript starters for all 7 verticals", async () => {
    const ctx = await connectTestClient({ env: {} });
    try {
      for (const vertical of ALL_VERTICAL_IDS) {
        for (const language of ["python", "typescript"]) {
          const res = await ctx.client.callTool({
            name: "ramen_scaffold_module",
            arguments: { vertical, language },
          });
          assert.equal(res.isError, undefined);
          const body = parseToolJson(res);
          assert.equal(body.vertical, vertical);
          assert.equal(body.language, language);
          assert.ok(ALL_BUNDLE_IDS.includes(body.bundle_id));
          assert.ok(body.code.length > 100);
          if (language === "python") {
            assert.match(body.install_command, /ramen-foundry==0\.7\.0/);
          } else {
            assert.match(body.code, /@ramen-ai\/node-core/);
          }
        }
      }

      const mismatch = await ctx.client.callTool({
        name: "ramen_scaffold_module",
        arguments: {
          vertical: "legal",
          language: "python",
          bundle_id: "ramen__shield_core_it",
        },
      });
      assert.equal(mismatch.isError, true);
    } finally {
      await ctx.close();
    }
  });

  it("ramen_verify_receipt verifies valid ALLOW and BLOCK receipts and rejects tampered vectors offline", async () => {
    const keyPair = await generateTestKeyPair();
    const input = JSON.stringify({ tool: "dispatch_manipulation", arguments: { speed: 0.2 } });
    const allowReceipt = await signV5Receipt({ keyPair, input, verdict: 1 });
    const blockReceipt = await signV5Receipt({
      keyPair,
      input,
      verdict: 0,
      id: "rcpt_00000000-0000-4000-8000-000000000002",
    });

    const ctx = await connectTestClient({
      env: {},
      publicKeys: keyPair.publicKeys,
    });
    try {
      const validAllow = parseToolJson(
        await ctx.client.callTool({
          name: "ramen_verify_receipt",
          arguments: { receipt: allowReceipt, input, expected_verdict: "allow" },
        }),
      );
      assert.equal(validAllow.valid, true);
      assert.equal(validAllow.offline, true);
      assert.equal(validAllow.verdict, "ALLOW");
      assert.equal(validAllow.input_bound, true);

      const validAllowNoInput = parseToolJson(
        await ctx.client.callTool({
          name: "ramen_verify_receipt",
          arguments: { receipt: allowReceipt },
        }),
      );
      assert.equal(validAllowNoInput.valid, true);
      assert.equal(validAllowNoInput.input_bound, false);

      const validBlock = parseToolJson(
        await ctx.client.callTool({
          name: "ramen_verify_receipt",
          arguments: { receipt: blockReceipt, input, expected_verdict: "block" },
        }),
      );
      assert.equal(validBlock.valid, true);
      assert.equal(validBlock.verdict, "BLOCK");

      const wrongInput = parseToolJson(
        await ctx.client.callTool({
          name: "ramen_verify_receipt",
          arguments: { receipt: allowReceipt, input: "tampered payload" },
        }),
      );
      assert.equal(wrongInput.valid, false);
      assert.match(wrongInput.reason, /payload_hash/);

      const tamperedPayload = {
        ...allowReceipt,
        canonical_payload: allowReceipt.canonical_payload.replace('"verdict":1', '"verdict":0'),
      };
      const tamperedRes = parseToolJson(
        await ctx.client.callTool({
          name: "ramen_verify_receipt",
          arguments: { receipt: tamperedPayload, input },
        }),
      );
      assert.equal(tamperedRes.valid, false);
      assert.match(tamperedRes.reason, /Signature/);

      const wrongExpected = parseToolJson(
        await ctx.client.callTool({
          name: "ramen_verify_receipt",
          arguments: { receipt: blockReceipt, input, expected_verdict: "allow" },
        }),
      );
      assert.equal(wrongExpected.valid, false);
      assert.match(wrongExpected.reason, /signed verdict/);
    } finally {
      await ctx.close();
    }
  });
});

describe("ramen_test_payload (keyless trial vs keyed + BYOK)", () => {
  it("uses keyless /api/v1/paas/try without credentials for trial-enabled bundles", async () => {
    const keyPair = await generateTestKeyPair();
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers, body: init?.body });
      const parsed = JSON.parse(String(init?.body));
      const receipt = await signV5Receipt({
        keyPair,
        input: parsed.input,
        verdict: 0,
        id: "trial_11111111-1111-4111-8111-111111111111",
      });
      return new Response(
        JSON.stringify(
          buildEvaluateEnvelope({
            allowed: false,
            receipt,
            steering: "Refuse destructive filesystem command.",
          }),
        ),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Ramen-Trial-Limit": "10",
            "X-Ramen-Trial-Remaining": "9",
            "X-Ramen-Trial-Reset": "1797984000",
          },
        },
      );
    };

    const ctx = await connectTestClient({
      env: {},
      fetchImpl,
      publicKeys: keyPair.publicKeys,
    });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_test_payload",
        arguments: {
          bundle_id: "ramen__shield_core_it",
          payload: { tool: "execute_shell_command", command: "rm -rf /" },
        },
      });
      assert.equal(res.isError, undefined);
      const body = parseToolJson(res);
      assert.equal(body.mode, "keyless_trial");
      assert.equal(body.allowed, false);
      assert.equal(body.verdict, "BLOCK");
      assert.equal(body.receipt_verified, true);
      assert.equal(body.trial_quota.remaining, 9);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "https://api.ramenai.dev/api/v1/paas/try");
      assert.equal(calls[0].headers.Authorization, undefined);
      assert.equal(calls[0].headers["X-Provider-Key"], undefined);
    } finally {
      await ctx.close();
    }
  });

  it("blocks keyed-only bundles and oversized payloads locally in keyless mode (0 HTTP calls)", async () => {
    let fetchCalls = 0;
    const fetchImpl = async () => {
      fetchCalls += 1;
      throw new Error("should not be called");
    };
    const ctx = await connectTestClient({ env: {}, fetchImpl });
    try {
      for (const keyedOnly of [
        "ramen__legal_workflow_invariance",
        "ramen__healthcare_clinical_ops_invariance",
        "ramen__amr_navigation_invariance",
      ]) {
        const res = await ctx.client.callTool({
          name: "ramen_test_payload",
          arguments: { bundle_id: keyedOnly, payload: { action: "sample" } },
        });
        assert.equal(res.isError, true);
        const body = parseToolJson(res);
        assert.equal(body.error_code, "KEYED_BUNDLE_REQUIRED");
      }

      const oversized = await ctx.client.callTool({
        name: "ramen_test_payload",
        arguments: {
          bundle_id: "ramen__shield_core_it",
          payload: "x".repeat(2100),
        },
      });
      assert.equal(oversized.isError, true);
      assert.equal(parseToolJson(oversized).error_code, "TRIAL_PAYLOAD_TOO_LARGE");

      const withContext = await ctx.client.callTool({
        name: "ramen_test_payload",
        arguments: {
          bundle_id: "ramen__shield_core_it",
          payload: "ls -la",
          context: { env: "dev" },
        },
      });
      assert.equal(withContext.isError, true);
      assert.equal(parseToolJson(withContext).error_code, "TRIAL_CONTEXT_UNSUPPORTED");
      assert.equal(fetchCalls, 0);
    } finally {
      await ctx.close();
    }
  });

  it("surfaces 429 TrialLimitError fail-closed with scope and quota metadata", async () => {
    const fetchImpl = async () =>
      new Response(
        JSON.stringify({
          error: {
            code: "TRIAL_RATE_LIMITED",
            message: "Daily limit reached",
            details: { scope: "network", reset_epoch_seconds: 1797984000 },
          },
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "120",
            "X-Ramen-Trial-Limit": "10",
            "X-Ramen-Trial-Remaining": "0",
            "X-Ramen-Trial-Reset": "1797984000",
            "X-Ramen-Trial-Scope": "network",
          },
        },
      );
    const ctx = await connectTestClient({ env: {}, fetchImpl });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_test_payload",
        arguments: { bundle_id: "ramen__shield_core_it", payload: "echo test" },
      });
      assert.equal(res.isError, true);
      const body = parseToolJson(res);
      assert.equal(body.allowed, false);
      assert.equal(body.status, 429);
      assert.equal(body.scope, "network");
      assert.equal(body.trial_quota.remaining, 0);
    } finally {
      await ctx.close();
    }
  });

  it("fails closed when RAMEN_API_KEY is empty and never downgrades to trial", async () => {
    let fetchCalls = 0;
    const ctx = await connectTestClient({
      env: { RAMEN_API_KEY: "   " },
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("should not be called");
      },
    });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_test_payload",
        arguments: { bundle_id: "ramen__shield_core_it", payload: "ls -la" },
      });
      assert.equal(res.isError, true);
      assert.equal(parseToolJson(res).error_code, "INVALID_API_KEY");
      assert.equal(fetchCalls, 0);
    } finally {
      await ctx.close();
    }
  });

  it("forwards BYOK headers when configured and omits them in managed mode", async () => {
    const keyPair = await generateTestKeyPair();
    const seenHeaders = [];
    const seenUrls = [];
    const fetchImpl = async (url, init) => {
      seenUrls.push(String(url));
      seenHeaders.push(init?.headers ?? {});
      const parsed = JSON.parse(String(init?.body));
      const receipt = await signV5Receipt({
        keyPair,
        input: parsed.input,
        verdict: 1,
      });
      return new Response(
        JSON.stringify(buildEvaluateEnvelope({ allowed: true, receipt })),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const byokCtx = await connectTestClient({
      env: {
        RAMEN_API_KEY: "ramen_ak_test_byok",
        RAMEN_BASE_URL: "https://eu.ramenai.dev",
        RAMEN_PROVIDER_KEY: "prov_secret_01",
        RAMEN_PROVIDER: "provider_beta",
      },
      fetchImpl,
      publicKeys: keyPair.publicKeys,
    });
    try {
      const res = await byokCtx.client.callTool({
        name: "ramen_test_payload",
        arguments: {
          bundle_id: "ramen__legal_workflow_invariance",
          payload: { tool: "submit_legal_filing", citations_verified: true },
          context: { env: "staging" },
        },
      });
      assert.equal(res.isError, undefined);
      const body = parseToolJson(res);
      assert.equal(body.mode, "keyed");
      assert.equal(body.allowed, true);
      assert.equal(body.receipt_verified, true);
      assert.equal(seenUrls[0], "https://eu.ramenai.dev/api/v1/paas/evaluate");
      assert.equal(seenHeaders[0].Authorization, "Bearer ramen_ak_test_byok");
      assert.equal(seenHeaders[0]["X-Provider-Key"], "prov_secret_01");
      assert.equal(seenHeaders[0]["X-Provider"], "provider_beta");
    } finally {
      await byokCtx.close();
    }

    const managedCtx = await connectTestClient({
      env: {
        RAMEN_API_KEY: "ramen_ak_test_managed",
        RAMEN_PROVIDER: "provider_beta",
      },
      fetchImpl,
      publicKeys: keyPair.publicKeys,
    });
    try {
      const res = await managedCtx.client.callTool({
        name: "ramen_test_payload",
        arguments: {
          bundle_id: "ramen__shield_core_it",
          payload: "echo ok",
        },
      });
      assert.equal(res.isError, undefined);
      assert.equal(seenHeaders[1].Authorization, "Bearer ramen_ak_test_managed");
      assert.equal(seenHeaders[1]["X-Provider-Key"], undefined);
      assert.equal(seenHeaders[1]["X-Provider"], undefined);
    } finally {
      await managedCtx.close();
    }
  });
});

describe("ramen_evaluate_action (Group B strictly keyed governance)", () => {
  it("strictly requires RAMEN_API_KEY and points keyless callers to ramen_test_payload", async () => {
    let fetchCalls = 0;
    const ctx = await connectTestClient({
      env: {},
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("should not be called");
      },
    });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_evaluate_action",
        arguments: {
          bundle_id: "ramen__shield_core_it",
          action: { tool: "execute_shell_command", command: "ls" },
        },
      });
      assert.equal(res.isError, true);
      const body = parseToolJson(res);
      assert.equal(body.allowed, false);
      assert.equal(body.verdict, "BLOCK");
      assert.equal(body.error_code, "API_KEY_REQUIRED");
      assert.match(body.message, /ramen_test_payload/);
      assert.equal(fetchCalls, 0);
    } finally {
      await ctx.close();
    }
  });

  it("evaluates keyed actions with verified receipt and Layer 1 privacy pre-check (0 raw snippet echo)", async () => {
    const keyPair = await generateTestKeyPair();
    const fetchImpl = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body));
      const receipt = await signV5Receipt({
        keyPair,
        input: parsed.input,
        verdict: 0,
      });
      return new Response(
        JSON.stringify(
          buildEvaluateEnvelope({
            allowed: false,
            receipt,
            steering: "Remove Safe Harbor identifiers before exchange.",
          }),
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const ctx = await connectTestClient({
      env: { RAMEN_API_KEY: "ramen_ak_eval_test" },
      fetchImpl,
      publicKeys: keyPair.publicKeys,
    });
    try {
      const ssn = "000-22-3333";
      const res = await ctx.client.callTool({
        name: "ramen_evaluate_action",
        arguments: {
          bundle_id: "ramen__healthcare_clinical_ops_invariance",
          action: {
            tool: "execute_clinical_data_exchange",
            arguments: { ssn, notes: `Identifier ${ssn}` },
          },
          privacy_precheck: true,
        },
      });
      assert.equal(res.isError, undefined);
      const body = parseToolJson(res);
      assert.equal(body.allowed, false);
      assert.equal(body.verdict, "BLOCK");
      assert.equal(body.receipt_verified, true);
      assert.match(body.scope_disclaimer, /non-diagnostic/i);
      assert.equal(body.privacy_precheck.flagged, true);
      assert.ok(body.privacy_precheck.categories.includes("ssn"));
      assert.equal(JSON.stringify(body.privacy_precheck).includes(ssn), false);
    } finally {
      await ctx.close();
    }
  });

  it("fails closed if server returns a forged or unsigned ALLOW response", async () => {
    const keyPair = await generateTestKeyPair();
    const fetchImpl = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body));
      const receipt = await signV5Receipt({
        keyPair,
        input: parsed.input,
        verdict: 0, // Signed BLOCK while claiming allowed: true
      });
      return new Response(
        JSON.stringify(buildEvaluateEnvelope({ allowed: true, receipt })),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const ctx = await connectTestClient({
      env: { RAMEN_API_KEY: "ramen_ak_eval_test" },
      fetchImpl,
      publicKeys: keyPair.publicKeys,
    });
    try {
      const res = await ctx.client.callTool({
        name: "ramen_evaluate_action",
        arguments: {
          bundle_id: "ramen__shield_core_it",
          action: "echo hello",
        },
      });
      assert.equal(res.isError, true);
      const body = parseToolJson(res);
      assert.equal(body.allowed, false);
      assert.equal(body.verdict, "BLOCK");
      assert.equal(body.receipt_verified, false);
      assert.equal(body.error_code, "RECEIPT_VERIFICATION_FAILED");
    } finally {
      await ctx.close();
    }
  });

  it("fails closed when RAMEN_API_KEY is empty or API returns transport failure", async () => {
    const emptyCtx = await connectTestClient({
      env: { RAMEN_API_KEY: "" },
    });
    try {
      const res = await emptyCtx.client.callTool({
        name: "ramen_evaluate_action",
        arguments: { bundle_id: "ramen__shield_core_it", action: "echo hi" },
      });
      assert.equal(res.isError, true);
      assert.equal(parseToolJson(res).error_code, "INVALID_API_KEY");
    } finally {
      await emptyCtx.close();
    }

    const errCtx = await connectTestClient({
      env: { RAMEN_API_KEY: "ramen_ak_eval_test" },
      fetchImpl: async () => new Response("Service unavailable", { status: 503 }),
    });
    try {
      const res = await errCtx.client.callTool({
        name: "ramen_evaluate_action",
        arguments: { bundle_id: "ramen__shield_core_it", action: "echo hi" },
      });
      assert.equal(res.isError, true);
      const body = parseToolJson(res);
      assert.equal(body.allowed, false);
      assert.equal(body.verdict, "BLOCK");
      assert.equal(body.status, 503);
    } finally {
      await errCtx.close();
    }
  });
});
