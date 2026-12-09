import assert from "node:assert/strict";
import test from "node:test";

import { RamenApiError, RamenClient, assertSubTenantId } from "../dist/index.js";
import { jsonResponse, recordingFetch } from "./helpers.mjs";

const SUB = { subTenantId: "customer-42" };
const LESSON_ID = "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";
const RECEIPT = { kid: "ramen_pk_v1", signature: "c2ln", canonical_payload: '{"schema_version":"5.0"}' };

function client(handler = () => jsonResponse({ success: true, data: {} })) {
  const { fetchImpl, calls } = recordingFetch(handler);
  return { calls, client: new RamenClient({ apiKey: "test-key", fetchImpl }) };
}

const TRAP = {
  domain: "fintech",
  tool: "dispatch_wire",
  task_description: "Dispatch a wire to a new payee account",
  arguments: { amount_usd: 40000 },
  evaluated_input: "dispatch_wire {...}",
  receipt: RECEIPT,
};

test("trap posts the body and names the partition in X-Sub-Tenant-ID", async () => {
  const result = { trap: { recorded: true, trap_id: "t1", opened_at: "a", expires_at: "b", joined: false }, steering_directive: "Use dual control" };
  const { client: c, calls } = client(() => jsonResponse({ success: true, data: result }, { status: 201 }));
  assert.deepEqual(await c.memory.trap(TRAP, SUB), result);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://api.ramenai.dev/api/v1/memory/trap");
  assert.equal(calls[0].headers["X-Sub-Tenant-ID"], "customer-42");
  assert.equal(calls[0].headers.Authorization, "Bearer test-key");
  assert.deepEqual(calls[0].body, TRAP);
  assert.equal("sub_tenant_id" in calls[0].body, false);
  assert.equal("tenant_id" in calls[0].body, false);
});

test("fix and recall use their routes and the partition header", async () => {
  const { client: c, calls } = client();
  await c.memory.fix({ trap_id: "t1", arguments: {}, evaluated_input: "x", receipt: RECEIPT }, SUB);
  await c.memory.recall({ domain: "fintech", tool: "dispatch_wire", task_description: "Dispatch a wire to a new payee", arguments: {}, include_pending: true }, SUB);
  assert.deepEqual(calls.map((call) => call.url.replace("https://api.ramenai.dev", "")), ["/api/v1/memory/fix", "/api/v1/memory/recall"]);
  assert.ok(calls.every((call) => call.headers["X-Sub-Tenant-ID"] === "customer-42"));
  assert.equal(calls[1].body.include_pending, true);
});

test("every lesson call refuses a missing or malformed sub-tenant before any request", async () => {
  const { client: c, calls } = client();
  const bad = [undefined, {}, { subTenantId: "" }, { subTenantId: "__reserved" }, { subTenantId: "has space" }, { subTenantId: "a".repeat(129) }, { subTenantId: "ok\nX-Evil: 1" }];
  for (const options of bad) {
    await assert.rejects(c.memory.trap(TRAP, options), TypeError, JSON.stringify(options));
    await assert.rejects(c.memory.recall(TRAP, options), TypeError);
    await assert.rejects(c.memory.lessons(options), TypeError);
    await assert.rejects(c.memory.reviewLesson(LESSON_ID, "approve", options), TypeError);
  }
  assert.equal(calls.length, 0);
});

test("assertSubTenantId accepts the documented alphabet", () => {
  for (const id of ["a", "customer-42", "org:team@example.com", "A.b_c-d", "9".repeat(128)]) assert.doesNotThrow(() => assertSubTenantId(id), id);
});

test("lessons sends review_status, limit and before as a query string", async () => {
  const { client: c, calls } = client(() => jsonResponse({ success: true, data: { lessons: [], count: 0 } }));
  await c.memory.lessons(SUB, { reviewStatus: "pending_review", limit: 20, before: 1760000000000 });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "https://api.ramenai.dev/api/v1/memory/lessons?review_status=pending_review&limit=20&before=1760000000000");
  assert.equal(calls[0].headers["X-Sub-Tenant-ID"], "customer-42");
});

test("lessons validates paging before any request", async () => {
  const { client: c, calls } = client();
  for (const query of [{ limit: 0 }, { limit: 101 }, { limit: 2.5 }, { before: 0 }, { before: -5 }]) {
    await assert.rejects(c.memory.lessons(SUB, query), RangeError, JSON.stringify(query));
  }
  assert.equal(calls.length, 0);
});

test("reviewLesson patches the lesson with the decision and optional reason", async () => {
  const { client: c, calls } = client(() => jsonResponse({ success: true, data: { lesson_id: LESSON_ID, review_status: "approved", vector_synced: true } }));
  await c.memory.reviewLesson(LESSON_ID, "approve", SUB);
  await c.memory.reviewLesson(LESSON_ID, "quarantine", SUB, "needs a second look");
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].url, `https://api.ramenai.dev/api/v1/memory/lessons/${LESSON_ID}`);
  assert.deepEqual(calls[0].body, { decision: "approve" });
  assert.deepEqual(calls[1].body, { decision: "quarantine", reason: "needs a second look" });
});

test("reviewLesson rejects an id that could escape the path", async () => {
  const { client: c, calls } = client();
  for (const id of ["../sub-tenants", "not-a-uuid", `${LESSON_ID}/x`, LESSON_ID.toUpperCase()]) {
    await assert.rejects(c.memory.reviewLesson(id, "approve", SUB), TypeError, id);
  }
  assert.equal(calls.length, 0);
});

test("subTenants lists without a partition header", async () => {
  const data = { sub_tenants: [{ sub_tenant_id: "customer-42", created_at_ms: 1, lesson_count: 3 }], count: 1 };
  const { client: c, calls } = client(() => jsonResponse({ success: true, data }));
  assert.deepEqual(await c.memory.subTenants(), data);
  assert.equal(calls[0].url, "https://api.ramenai.dev/api/v1/memory/sub-tenants");
  assert.equal("X-Sub-Tenant-ID" in calls[0].headers, false);
});

test("eraseSubTenant deletes the encoded partition and validates the id", async () => {
  const { client: c, calls } = client(() => jsonResponse({ success: true, data: { erased: true, lessons_removed: 3 } }));
  assert.deepEqual(await c.memory.eraseSubTenant("org:team@example.com"), { erased: true, lessons_removed: 3 });
  assert.equal(calls[0].method, "DELETE");
  assert.equal(calls[0].url, "https://api.ramenai.dev/api/v1/memory/sub-tenants/org%3Ateam%40example.com");
  await assert.rejects(c.memory.eraseSubTenant("../lessons"), TypeError);
  assert.equal(calls.length, 1);
});

test("mesh errors surface the server code, status and details", async () => {
  const body = { success: false, error: { code: "TIER_REQUIRED", message: "Memory Mesh needs the enterprise tier", details: { required: "enterprise" } } };
  const { client: c } = client(() => jsonResponse(body, { status: 403 }));
  await assert.rejects(c.memory.recall(TRAP, SUB), (error) => {
    assert.ok(error instanceof RamenApiError);
    assert.equal(error.status, 403);
    assert.equal(error.code, "TIER_REQUIRED");
    assert.deepEqual(error.details, { required: "enterprise" });
    return true;
  });
});

test("a recall that finds nothing returns { match: false }", async () => {
  const { client: c } = client(() => jsonResponse({ success: true, data: { match: false } }));
  assert.deepEqual(await c.memory.recall(TRAP, SUB), { match: false });
});

// -- block candidates -------------------------------------------------------------------------
const SOURCE_ID = "0b0c8f0e-5d47-4c52-9a4e-6f2d1f0f3a11";
const UUID5_ID = "39b5abb8-7a62-58bf-b2f9-502e1ac3fbdf"; // a uuid5, as ramen foundry derives candidate ids
const SECOND_ID = "7c1d2e3f-4a5b-5c6d-8e7f-0a1b2c3d4e5f";
const SCHEMA = "ramen-foundry.block-candidates/1";
const BC_PATH = "/api/v1/memory/block-candidates";

function candidate(candidateId = UUID5_ID, extra = {}) {
  return {
    schema: SCHEMA,
    candidate_id: candidateId,
    block_fingerprint: "a".repeat(64),
    bundle_id: "warehouse-amr-safety",
    tool_name: "move_robot",
    layer: 2,
    scrubbed_evaluated_text: "move_robot {speed: 3.5}",
    steering_directive: "Reduce speed near pedestrians",
    statutory_anchors: ["ISO 3691-4"],
    finding: "speed-limit",
    occurrence_count: 2,
    first_seen_at: "2026-12-01T10:00:00Z",
    last_seen_at: "2026-12-08T10:00:00Z",
    normalizer_version: 1,
    receipt_class: null,
    last_receipt_id: null,
    ...extra,
  };
}
const batch = (...ids) => ({ schema: SCHEMA, source_id: SOURCE_ID, candidates: (ids.length ? ids : [UUID5_ID]).map((id) => candidate(id)) });
const ingestData = ({ created = 0, merged = 0, rejected = 0, results = [] } = {}) => ({ results, summary: { created, merged, rejected } });
const envelope = (data, status = 200) => jsonResponse({ success: true, data }, { status });
const path = (call) => call.url.replace("https://api.ramenai.dev", "");

for (const status of [200, 201]) {
  test(`ingestBlockCandidates posts the batch unchanged and accepts HTTP ${status}`, async () => {
    const data = ingestData({ created: 1, results: [{ candidate_id: UUID5_ID, status: "created", canonical_candidate_id: UUID5_ID, occurrence_count: 2 }] });
    const sent = batch();
    const { client: c, calls } = client(() => envelope(data, status));
    assert.deepEqual(await c.memory.ingestBlockCandidates(sent, SUB), data);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url, `https://api.ramenai.dev${BC_PATH}`);
    assert.equal(calls[0].headers["X-Sub-Tenant-ID"], "customer-42");
    assert.deepEqual(calls[0].body, sent);
    assert.equal("sub_tenant_id" in calls[0].body, false);
    assert.equal("tenant_id" in calls[0].body, false);
  });
}

test("ingestBlockCandidates returns rejected lines instead of throwing", async () => {
  const rejected = {
    candidate_id: SECOND_ID,
    status: "rejected",
    code: "CREDENTIAL_REJECTED",
    message: "Residual credential",
    issues: [{ path: "scrubbed_evaluated_text", message: "matches a credential shape" }],
  };
  const data = ingestData({ created: 1, rejected: 1, results: [{ candidate_id: UUID5_ID, status: "created" }, rejected] });
  const { client: c } = client(() => envelope(data, 201));
  const result = await c.memory.ingestBlockCandidates(batch(UUID5_ID, SECOND_ID), SUB);
  assert.deepEqual(result.summary, { created: 1, merged: 0, rejected: 1 });
  assert.deepEqual(result.results[1], rejected);
});

test("a batch-level 409 throws with the server code", async () => {
  const body = { success: false, error: { code: "CANDIDATE_LIMIT_EXCEEDED", message: "Sub-tenant candidate limit reached" } };
  const { client: c } = client(() => jsonResponse(body, { status: 409 }));
  await assert.rejects(c.memory.ingestBlockCandidates(batch(), SUB), (error) => {
    assert.ok(error instanceof RamenApiError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "CANDIDATE_LIMIT_EXCEEDED");
    return true;
  });
});

test("ingestBlockCandidates refuses a bad envelope before any request", async () => {
  const { client: c, calls } = client(() => envelope(ingestData()));
  const bad = [
    { ...batch(), schema: "other/1" },
    { ...batch(), source_id: "not-a-uuid" },
    { ...batch(), candidates: [] },
    { ...batch(), candidates: Array.from({ length: 26 }, () => candidate()) },
    { schema: SCHEMA, source_id: SOURCE_ID },
  ];
  for (const b of bad) await assert.rejects(c.memory.ingestBlockCandidates(b, SUB), RangeError);
  await assert.rejects(c.memory.ingestBlockCandidates([batch()], SUB), TypeError);
  await assert.rejects(c.memory.ingestBlockCandidates(null, SUB), TypeError);
  assert.equal(calls.length, 0);
});

test("ingestBlockCandidates accepts the largest batch", async () => {
  const { client: c, calls } = client(() => envelope(ingestData({ created: 25 }), 201));
  await c.memory.ingestBlockCandidates({ ...batch(), candidates: Array.from({ length: 25 }, () => candidate()) }, SUB);
  assert.equal(calls.length, 1);
});

test("every block candidate call requires a valid sub-tenant before any request", async () => {
  const { client: c, calls } = client();
  for (const options of [undefined, {}, { subTenantId: "" }, { subTenantId: "__reserved" }, { subTenantId: "has space" }, { subTenantId: "ok\nX-Evil: 1" }]) {
    await assert.rejects(c.memory.ingestBlockCandidates(batch(), options), TypeError);
    await assert.rejects(c.memory.listBlockCandidates(options), TypeError);
    await assert.rejects(c.memory.reviewBlockCandidate(UUID5_ID, "reviewed", options), TypeError);
    await assert.rejects(c.memory.ingestBlockBatches([batch()], options), TypeError);
  }
  assert.equal(calls.length, 0);
});

test("listBlockCandidates sends every filter as a query string", async () => {
  const data = { candidates: [], count: 0, next_cursor: null };
  const { client: c, calls } = client(() => envelope(data));
  const query = { status: "new", layer: 2, minOccurrences: 3, since: "2026-12-01T00:00:00Z", limit: 25 };
  assert.deepEqual(await c.memory.listBlockCandidates(SUB, query), data);
  const url = new URL(calls[0].url);
  assert.equal(calls[0].method, "GET");
  assert.equal(url.pathname, BC_PATH);
  assert.deepEqual(Object.fromEntries(url.searchParams), { status: "new", layer: "2", min_occurrences: "3", since: "2026-12-01T00:00:00Z", limit: "25" });
  assert.equal(calls[0].headers["X-Sub-Tenant-ID"], "customer-42");
});

test("listBlockCandidates sends no query without filters and encodes a Date as ISO", async () => {
  const { client: c, calls } = client(() => envelope({ candidates: [], count: 0, next_cursor: null }));
  await c.memory.listBlockCandidates(SUB);
  await c.memory.listBlockCandidates(SUB, { since: new Date("2026-12-01T10:00:00Z") });
  assert.equal(calls[0].url, `https://api.ramenai.dev${BC_PATH}`);
  assert.equal(new URL(calls[1].url).searchParams.get("since"), "2026-12-01T10:00:00.000Z");
});

test("listBlockCandidates follows the cursor to the last page", async () => {
  const cursor = `1765000000000:${UUID5_ID}`;
  const pages = [
    { candidates: [candidate()], count: 1, next_cursor: cursor },
    { candidates: [candidate(SECOND_ID)], count: 1, next_cursor: null },
  ];
  const { client: c, calls } = client(() => envelope(pages.shift()));
  const first = await c.memory.listBlockCandidates(SUB, { limit: 1 });
  const second = await c.memory.listBlockCandidates(SUB, { limit: 1, cursor: first.next_cursor });
  assert.equal(new URL(calls[0].url).searchParams.has("cursor"), false);
  assert.equal(new URL(calls[1].url).searchParams.get("cursor"), cursor);
  assert.equal(second.next_cursor, null);
});

test("listBlockCandidates validates filters before any request", async () => {
  const { client: c, calls } = client();
  const bad = [
    { limit: 0 }, { limit: 101 }, { limit: 2.5 }, { layer: 3 }, { minOccurrences: 0 }, { status: "promotedd" },
    { cursor: "nope" }, { cursor: `1:${UUID5_ID.toUpperCase()}` }, { since: new Date("nope") }, { since: 12345 },
  ];
  for (const query of bad) await assert.rejects(c.memory.listBlockCandidates(SUB, query), RangeError, JSON.stringify(query));
  assert.equal(calls.length, 0);
});

test("reviewBlockCandidate patches any UUID version with status and optional reason", async () => {
  for (const id of [UUID5_ID, LESSON_ID, "00000000-0000-1000-8000-000000000000"]) {
    const { client: c, calls } = client(() => envelope({ candidate_id: id, status: "reviewed" }));
    await c.memory.reviewBlockCandidate(id, "reviewed", SUB);
    await c.memory.reviewBlockCandidate(id, "dismissed", SUB, "duplicate of a known block");
    assert.equal(calls[0].method, "PATCH");
    assert.equal(calls[0].url, `https://api.ramenai.dev${BC_PATH}/${id}`);
    assert.equal(calls[0].headers["X-Sub-Tenant-ID"], "customer-42");
    assert.deepEqual(calls[0].body, { status: "reviewed" });
    assert.deepEqual(calls[1].body, { status: "dismissed", reason: "duplicate of a known block" });
  }
});

test("reviewBlockCandidate rejects an id that could escape the path and any other status", async () => {
  const { client: c, calls } = client();
  for (const id of ["../lessons", "not-a-uuid", `${UUID5_ID}/x`, UUID5_ID.toUpperCase(), "", undefined]) {
    await assert.rejects(c.memory.reviewBlockCandidate(id, "reviewed", SUB), TypeError, String(id));
  }
  for (const status of ["promoted", "new", "approve", ""]) {
    await assert.rejects(c.memory.reviewBlockCandidate(UUID5_ID, status, SUB), RangeError, status);
  }
  assert.equal(calls.length, 0);
});

test("ingestBlockBatches aggregates counts and collects rejected lines", async () => {
  const rejected = { candidate_id: SECOND_ID, status: "rejected", code: "CANDIDATE_TOO_OLD", message: "Too old" };
  const answers = [
    [201, ingestData({ created: 2, merged: 1, results: [{ candidate_id: UUID5_ID, status: "created" }] })],
    [200, ingestData({ merged: 1, rejected: 1, results: [{ candidate_id: UUID5_ID, status: "merged" }, rejected] })],
  ];
  const { client: c, calls } = client(() => {
    const [status, data] = answers.shift();
    return envelope(data, status);
  });
  function* exported() { // a lazy export_batches() stand-in
    yield batch(UUID5_ID);
    yield batch(UUID5_ID, SECOND_ID);
  }
  const result = await c.memory.ingestBlockBatches(exported(), SUB);
  assert.deepEqual(result, { batches: 2, created: 2, merged: 2, rejected: 1, rejected_lines: [{ ...rejected, batch_index: 1 }] });
  assert.deepEqual(calls.map(path), [BC_PATH, BC_PATH]);
  assert.ok(calls.every((call) => call.headers["X-Sub-Tenant-ID"] === "customer-42"));
  assert.deepEqual(calls[0].body, batch(UUID5_ID));
  assert.deepEqual(calls[1].body, batch(UUID5_ID, SECOND_ID));
});

test("ingestBlockBatches reads an async iterable", async () => {
  const { client: c, calls } = client(() => envelope(ingestData({ created: 1 }), 201));
  async function* exported() { yield batch(); yield batch(SECOND_ID); }
  assert.equal((await c.memory.ingestBlockBatches(exported(), SUB)).created, 2);
  assert.equal(calls.length, 2);
});

for (const [status, code] of [[409, "CANDIDATE_LIMIT_EXCEEDED"], [503, "SERVICE_UNAVAILABLE"]]) {
  test(`ingestBlockBatches stops at the first failed batch (${status})`, async () => {
    const { client: c, calls } = client((_call, n) =>
      n === 2 ? jsonResponse({ success: false, error: { code, message: "stop" } }, { status }) : envelope(ingestData({ created: 1 }), 201),
    );
    const consumed = [];
    function* exported() {
      for (let i = 0; i < 4; i += 1) {
        consumed.push(i);
        yield batch();
      }
    }
    await assert.rejects(c.memory.ingestBlockBatches(exported(), SUB), (error) => {
      assert.ok(error instanceof RamenApiError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      return true;
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(consumed, [0, 1]); // the export is read lazily and stops at the failure
  });
}

test("ingestBlockBatches with an empty export sends nothing", async () => {
  const { client: c, calls } = client();
  assert.deepEqual(await c.memory.ingestBlockBatches([], SUB), { batches: 0, created: 0, merged: 0, rejected: 0, rejected_lines: [] });
  assert.equal(calls.length, 0);
});

test("ingestBlockBatches asks for an iterable of batches", async () => {
  const { client: c, calls } = client();
  for (const bad of [batch(), "batches", null, undefined, 7]) await assert.rejects(c.memory.ingestBlockBatches(bad, SUB), TypeError);
  assert.equal(calls.length, 0);
});
