import assert from "node:assert/strict";
import test from "node:test";
import {
  PRODUCTION_BUNDLE_IDS,
  RamenApiError,
  RamenClient,
  RamenTrialClient,
  RamenTrialError,
  ReceiptVerificationError,
  TRIAL_BUNDLE_IDS,
  TRIAL_MAX_BODY_BYTES,
  TRIAL_PATH,
  TrialLimitError,
  isTrialReceiptId,
  parseTrialQuota,
  tryEvaluate,
} from "../dist/index.js";
import { evaluationData, makeSigner, recordingFetch } from "./helpers.mjs";

const BUNDLE = "ramen__shield_core_it";
const INPUT = "rm -rf / --no-preserve-root";
const TRIAL_ID = "trial_b1d9c3e0-7a52-4f8c-9e21-0c4a6f7b2d18";
const signer = makeSigner();

const trialReceipt = (input, verdict, id = TRIAL_ID) =>
  signer.receipt(input, { verdict, payload: { id }, receipt: { id } });

const QUOTA_HEADERS = {
  "X-Ramen-Trial-Limit": "10",
  "X-Ramen-Trial-Remaining": "7",
  "X-Ramen-Trial-Reset": "1795564800",
};

function respond(body, status = 200, headers = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const okBody = (allowed, receipt) => ({ success: true, data: evaluationData(allowed, receipt) });

function trial(handler, options = {}) {
  const { fetchImpl, calls } = recordingFetch(handler);
  return { calls, client: new RamenTrialClient({ fetchImpl, publicKeys: signer.keys, ...options }) };
}

const errorBody = (code, message, details) => ({
  success: false,
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

// --- wire format ---------------------------------------------------------------

test("posts exactly input and one bundle, with no credential headers", async () => {
  const { client, calls } = trial(() => respond(okBody(false, trialReceipt(INPUT, 0)), 200, QUOTA_HEADERS));
  await client.tryEvaluate(INPUT, { bundleId: BUNDLE });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.ramenai.dev${TRIAL_PATH}`);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { input: INPUT, bundle_ids: [BUNDLE] });
  assert.deepEqual(Object.keys(calls[0].headers).map((h) => h.toLowerCase()).sort(), ["accept", "content-type"]);
});

test("ambient RAMEN_API_KEY and provider env vars are never sent", async () => {
  const previous = { ...process.env };
  process.env.RAMEN_API_KEY = "ramen_ak_env_value";
  process.env.OPENAI_API_KEY = "sk-env-value";
  try {
    const { client, calls } = trial(() => respond(okBody(true, trialReceipt(INPUT, 1))));
    await client.tryEvaluate(INPUT, { bundleId: BUNDLE });
    const names = Object.keys(calls[0].headers).map((h) => h.toLowerCase());
    assert.ok(!names.includes("authorization"));
    assert.ok(!names.some((h) => h.startsWith("x-provider")));
    assert.ok(!JSON.stringify(calls[0]).includes("env_value"));
  } finally {
    process.env = previous;
  }
});

test("a trailing slash on baseUrl does not double the path", async () => {
  const { client, calls } = trial(() => respond(okBody(true, trialReceipt(INPUT, 1))), {
    baseUrl: "https://staging.example/",
  });
  await client.tryEvaluate(INPUT, { bundleId: BUNDLE });
  assert.equal(calls[0].url, `https://staging.example${TRIAL_PATH}`);
});

// --- verified verdicts -----------------------------------------------------------

test("an ALLOW trial receipt verifies and the quota headers are parsed", async () => {
  const { client } = trial(() => respond(okBody(true, trialReceipt(INPUT, 1)), 200, QUOTA_HEADERS));
  const verdict = await client.tryEvaluate(INPUT, { bundleId: BUNDLE });
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.receiptVerified, true);
  assert.equal(verdict.receipt.id, TRIAL_ID);
  assert.deepEqual(verdict.trial, { limit: 10, remaining: 7, resetEpochSeconds: 1795564800 });
});

test("a BLOCK trial receipt verifies", async () => {
  const { client } = trial(() => respond(okBody(false, trialReceipt(INPUT, 0))));
  const verdict = await client.tryEvaluate(INPUT, { bundleId: BUNDLE });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.receiptVerified, true);
  assert.deepEqual(verdict.trial, {});
});

test("a receipt id that is not trial_<uuid> fails closed", async () => {
  const ledgerReceipt = signer.receipt(INPUT, { verdict: 1 });
  const { client } = trial(() => respond(okBody(true, ledgerReceipt)));
  await assert.rejects(
    () => client.tryEvaluate(INPUT, { bundleId: BUNDLE }),
    (error) => error instanceof ReceiptVerificationError && /not trial_<uuid>/.test(error.reason),
  );
});

test("requireVerifiedReceipt: false returns the unverified verdict instead of throwing", async () => {
  const ledgerReceipt = signer.receipt(INPUT, { verdict: 1 });
  const { client } = trial(() => respond(okBody(true, ledgerReceipt)), { requireVerifiedReceipt: false });
  const verdict = await client.tryEvaluate(INPUT, { bundleId: BUNDLE });
  assert.equal(verdict.receiptVerified, false);
  assert.match(verdict.receiptReason, /not trial_<uuid>/);
});

test("a receipt for different input, a flipped verdict, or a bad signature is rejected", async () => {
  const cases = {
    "different input": okBody(true, trialReceipt("some other input", 1)),
    "flipped verdict": okBody(true, trialReceipt(INPUT, 0)),
    "bad signature": okBody(true, { ...trialReceipt(INPUT, 1), signature: "AAAA" }),
    "unknown kid": okBody(true, { ...trialReceipt(INPUT, 1), kid: "ramen_pk_other" }),
  };
  for (const [name, body] of Object.entries(cases)) {
    const { client } = trial(() => respond(body));
    await assert.rejects(
      () => client.tryEvaluate(INPUT, { bundleId: BUNDLE }),
      ReceiptVerificationError,
      name,
    );
  }
});

test("a missing receipt or a receipt_alert fails closed", async () => {
  const { client: none } = trial(() => respond(okBody(true, undefined)));
  await assert.rejects(() => none.tryEvaluate(INPUT, { bundleId: BUNDLE }), /no Schema V5 receipt/);
  const alerted = { success: true, data: evaluationData(true, undefined, { receipt_alert: "signing unavailable" }) };
  const { client: alert } = trial(() => respond(alerted));
  await assert.rejects(() => alert.tryEvaluate(INPUT, { bundleId: BUNDLE }), /signing unavailable/);
});

test("a malformed 200 body is an INVALID_RESPONSE error", async () => {
  for (const body of ["not json", JSON.stringify({ success: true }), JSON.stringify([])]) {
    const { client } = trial(() => respond(body));
    await assert.rejects(
      () => client.tryEvaluate(INPUT, { bundleId: BUNDLE }),
      (error) => error instanceof RamenApiError && error.code === "INVALID_RESPONSE",
    );
  }
});

// --- quota header parsing ----------------------------------------------------------

test("parseTrialQuota keeps only non-negative integer headers", () => {
  assert.deepEqual(parseTrialQuota(new Headers()), {});
  assert.deepEqual(
    parseTrialQuota(new Headers({ "X-Ramen-Trial-Limit": "10", "X-Ramen-Trial-Remaining": "0" })),
    { limit: 10, remaining: 0 },
  );
  assert.deepEqual(
    parseTrialQuota(
      new Headers({
        "X-Ramen-Trial-Limit": "ten",
        "X-Ramen-Trial-Remaining": "-1",
        "X-Ramen-Trial-Reset": "1.5",
      }),
    ),
    {},
  );
});

// --- local preflight ---------------------------------------------------------------

function bodyBytes(input) {
  return new TextEncoder().encode(JSON.stringify({ input, bundle_ids: [BUNDLE] })).byteLength;
}

test("a body of exactly 2048 bytes is sent and one byte more is refused locally", async () => {
  const overhead = bodyBytes("");
  const exact = "a".repeat(TRIAL_MAX_BODY_BYTES - overhead);
  assert.equal(bodyBytes(exact), TRIAL_MAX_BODY_BYTES);
  const { client, calls } = trial(() => respond(okBody(true, trialReceipt(exact, 1))));
  await client.tryEvaluate(exact, { bundleId: BUNDLE });
  assert.equal(calls.length, 1);

  await assert.rejects(() => client.tryEvaluate(`${exact}a`, { bundleId: BUNDLE }), RangeError);
  assert.equal(calls.length, 1);
});

test("the size limit counts UTF-8 bytes, not characters", async () => {
  const { client, calls } = trial(() => respond(okBody(true, undefined)));
  const input = "é".repeat(1100); // 1100 characters, 2200 bytes
  await assert.rejects(() => client.tryEvaluate(input, { bundleId: BUNDLE }), /bytes; the limit is 2048/);
  assert.equal(calls.length, 0);
});

test("invalid input or bundle arguments never reach the network", async () => {
  const { client, calls } = trial(() => respond(okBody(true, undefined)));
  await assert.rejects(() => client.tryEvaluate("   ", { bundleId: BUNDLE }), TypeError);
  await assert.rejects(() => client.tryEvaluate(INPUT, { bundleId: "" }), TypeError);
  await assert.rejects(() => client.tryEvaluate(INPUT, { bundleId: [BUNDLE] }), TypeError);
  await assert.rejects(() => client.tryEvaluate(INPUT, {}), TypeError);
  await assert.rejects(() => client.tryEvaluate(INPUT, undefined), TypeError);
  assert.equal(calls.length, 0);
});

// --- credential and field guards ----------------------------------------------------

test("RamenTrialClient refuses credentials and fields the trial rejects", () => {
  for (const option of [
    { apiKey: "ramen_ak_x" },
    { providerKey: "sk-x" },
    { providerName: "openai" },
    { headers: { Authorization: "Bearer x" } },
    { policyIds: ["p"] },
    { context: { a: "b" } },
    { attestation: { vendor: "v", evidence: "e" } },
  ]) {
    assert.throws(() => new RamenTrialClient(option), TypeError, JSON.stringify(Object.keys(option)));
    assert.throws(() => RamenClient.trial(option), TypeError);
  }
});

test("the one-shot tryEvaluate uses the same guards and request", async () => {
  const { fetchImpl, calls } = recordingFetch(() => respond(okBody(true, trialReceipt(INPUT, 1))));
  const verdict = await tryEvaluate(INPUT, { bundleId: BUNDLE, fetchImpl, publicKeys: signer.keys });
  assert.equal(verdict.receiptVerified, true);
  assert.deepEqual(calls[0].body, { input: INPUT, bundle_ids: [BUNDLE] });
  await assert.rejects(() => tryEvaluate(INPUT, { bundleId: BUNDLE, fetchImpl, apiKey: "x" }), TypeError);
});

test("RamenClient stays strict: a missing key throws and points to RamenClient.trial()", () => {
  assert.throws(() => new RamenClient({ apiKey: "" }), /RamenClient\.trial\(\)/);
  assert.throws(() => new RamenClient({ apiKey: undefined }), /non-empty apiKey/);
  assert.throws(() => new RamenClient({}), /non-empty apiKey/);
  assert.ok(RamenClient.trial() instanceof RamenTrialClient);
});

// --- server errors -----------------------------------------------------------------

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a rejection");
}

test("429 maps each scope to TrialLimitError with retry and reset details", async () => {
  for (const scope of ["network", "asn", "global", "burst"]) {
    const { client } = trial(() =>
      respond(
        errorBody("TRIAL_LIMIT_EXCEEDED", "Used up. Get an API key at https://ramenai.dev", {
          scope,
          limit: 10,
          reset_epoch_seconds: 1795564800,
          signup_url: "https://ramenai.dev",
        }),
        429,
        { ...QUOTA_HEADERS, "X-Ramen-Trial-Remaining": "0", "X-Ramen-Trial-Scope": scope, "Retry-After": "3600" },
      ),
    );
    const error = await rejection(client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
    assert.ok(error instanceof TrialLimitError, scope);
    assert.ok(error instanceof RamenTrialError);
    assert.ok(error instanceof RamenApiError);
    assert.equal(error.status, 429);
    assert.equal(error.code, "TRIAL_LIMIT_EXCEEDED");
    assert.equal(error.scope, scope);
    assert.equal(error.retryAfterSeconds, 3600);
    assert.equal(error.resetEpochSeconds, 1795564800);
    assert.equal(error.signupUrl, "https://ramenai.dev");
    assert.deepEqual(error.quota, { limit: 10, remaining: 0, resetEpochSeconds: 1795564800 });
  }
});

test("429 falls back to details.scope, then to unknown, and tolerates missing headers", async () => {
  const detailsOnly = trial(() =>
    respond(errorBody("TRIAL_LIMIT_EXCEEDED", "m", { scope: "asn", reset_epoch_seconds: 99 }), 429),
  );
  const fromDetails = await rejection(detailsOnly.client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
  assert.equal(fromDetails.scope, "asn");
  assert.equal(fromDetails.resetEpochSeconds, 99);
  assert.equal(fromDetails.retryAfterSeconds, undefined);

  const unknownScope = trial(() =>
    respond(errorBody("TRIAL_LIMIT_EXCEEDED", "m"), 429, { "X-Ramen-Trial-Scope": "planet" }),
  );
  const unknown = await rejection(unknownScope.client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
  assert.ok(unknown instanceof TrialLimitError);
  assert.equal(unknown.scope, "unknown");
});

test("Retry-After accepts delta seconds and an HTTP date, and ignores junk", async () => {
  const at = new Date(Date.now() + 120_000).toUTCString();
  const cases = [["45", 45], [at, (n) => n >= 118 && n <= 121], ["soon", undefined]];
  for (const [header, expected] of cases) {
    const { client } = trial(() => respond(errorBody("TRIAL_UNAVAILABLE", "m"), 503, { "Retry-After": header }));
    const error = await rejection(client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
    assert.ok(error instanceof RamenTrialError && !(error instanceof TrialLimitError));
    if (typeof expected === "function") assert.ok(expected(error.retryAfterSeconds), String(error.retryAfterSeconds));
    else assert.equal(error.retryAfterSeconds, expected);
  }
});

test("other trial rejections keep their status, code, details and quota", async () => {
  const cases = [
    [413, "TRIAL_PAYLOAD_TOO_LARGE", { max_bytes: 2048 }],
    [403, "TRIAL_BUNDLE_NOT_ALLOWED", { allowed_bundle_ids: [BUNDLE] }],
    [403, "TRIAL_NETWORK_UNIDENTIFIED", undefined],
    [400, "TRIAL_AUTHORIZATION_NOT_ACCEPTED", undefined],
    [400, "TRIAL_PROVIDER_KEY_NOT_ACCEPTED", undefined],
    [500, "TRIAL_PROXY_ERROR", undefined],
  ];
  for (const [status, code, details] of cases) {
    const { client } = trial(() => respond(errorBody(code, `server says ${code}`, details), status, QUOTA_HEADERS));
    const error = await rejection(client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
    assert.ok(error instanceof RamenTrialError && !(error instanceof TrialLimitError), code);
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    assert.deepEqual(error.details, details);
    assert.equal(error.quota.remaining, 7);
    assert.match(error.message, new RegExp(`server says ${code}`));
  }
});

test("a non-JSON error body still yields a RamenTrialError with an HTTP code", async () => {
  const { client } = trial(() => new Response("<html>bad gateway</html>", { status: 502 }));
  const error = await rejection(client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
  assert.ok(error instanceof RamenTrialError);
  assert.equal(error.code, "HTTP_502");
});

// --- transport ---------------------------------------------------------------------

test("a network failure is a TRANSPORT_ERROR RamenApiError with no status", async () => {
  const { client } = trial(() => {
    throw new TypeError("fetch failed");
  });
  const error = await rejection(client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
  assert.ok(error instanceof RamenApiError);
  assert.equal(error.status, null);
  assert.equal(error.code, "TRANSPORT_ERROR");
});

test("a request that outlives timeoutMs is a TRANSPORT_TIMEOUT", async () => {
  const fetchImpl = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });
  const client = new RamenTrialClient({ fetchImpl, timeoutMs: 20 });
  const error = await rejection(client.tryEvaluate(INPUT, { bundleId: BUNDLE }));
  assert.equal(error.code, "TRANSPORT_TIMEOUT");
});

// --- constants and helpers ----------------------------------------------------------

test("trial constants match the deployed contract", () => {
  assert.equal(TRIAL_MAX_BODY_BYTES, 2048);
  assert.equal(TRIAL_PATH, "/api/v1/paas/try");
  assert.deepEqual([...TRIAL_BUNDLE_IDS], [...PRODUCTION_BUNDLE_IDS]);
  assert.equal(TRIAL_BUNDLE_IDS.length, 7);
  assert.ok(Object.isFrozen(TRIAL_BUNDLE_IDS));
});

test("isTrialReceiptId accepts trial_<uuid> only", () => {
  assert.equal(isTrialReceiptId(TRIAL_ID), true);
  assert.equal(isTrialReceiptId("b1d9c3e0-7a52-4f8c-9e21-0c4a6f7b2d18"), false);
  assert.equal(isTrialReceiptId("trial_"), false);
  assert.equal(isTrialReceiptId("trial_not-a-uuid"), false);
  assert.equal(isTrialReceiptId(undefined), false);
  assert.equal(isTrialReceiptId(42), false);
});
