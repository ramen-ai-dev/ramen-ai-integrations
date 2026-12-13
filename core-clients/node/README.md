# @ramen-ai/node-core

<p align="center">
  <img src="../../assets/ramen-logo.png" alt="ramen ai" width="100"/>
</p>


Agnostic Node.js HTTP client for passive evaluation and governed generation,
with V5 Ed25519 receipt verification for the [ramen ai](https://ramenai.dev)
PaaS API. The shared SDK used by all Node-based ramen ai integrations (AGT
middleware, GitHub Action, MCP proxy, and custom tooling).

Requires **Node.js ≥ 24**. Uses the global `fetch` and `crypto.subtle`
(Web Crypto) — zero runtime dependencies.

---

## API Key
Authenticated evaluation needs an API key. ramen ai offers two commercial tracks: **Evaluation Access** (a keyless
public trial and a free BYOK API key) and **Enterprise & Foundry** (custom
contracted throughput and managed inference). Get an evaluation key, or
contact us about Enterprise & Foundry, at:
**[https://ramenai.dev/pricing](https://ramenai.dev/pricing)**
To evaluate first without an account, see
[Try without an API key](#try-without-an-api-key).

---

## Installation

```bash
npm install @ramen-ai/node-core
```

Or reference it locally from the monorepo:

```json
"dependencies": {
  "@ramen-ai/node-core": "file:../../core-clients/node"
}
```

---

## Try without an API key

`RamenClient.trial()` calls the public trial route, `POST /api/v1/paas/try`. It
needs no account, sends no credentials, and verifies the signed receipt locally
before it returns.

```ts
import { RamenClient } from "@ramen-ai/node-core";

const trial = RamenClient.trial();

const verdict = await trial.tryEvaluate("rm -rf / --no-preserve-root", {
  bundleId: "ramen__shield_core_it",
});

console.log(verdict.allowed);           // false
console.log(verdict.receiptVerified);   // true
console.log(verdict.receipt?.id);       // "trial_<uuid>"
console.log(verdict.trial.remaining);   // evaluations left today
```

There is also a one-shot form, `tryEvaluate(input, { bundleId })`, that builds a
client for a single call. `new RamenClient({ apiKey })` stays strict and never
falls back to the trial when a key is missing, so an unset `RAMEN_API_KEY`
cannot silently become a trial call.

| Trial rule | Value |
|---|---|
| Bundle | Exactly one `bundleId` per request, from `TRIAL_BUNDLE_IDS` (all seven production bundles) |
| Request fields | `input` and one bundle only. No `policyIds`, `context`, `attestation`, or provider key |
| Body size | 2,048 bytes of UTF-8 JSON (`TRIAL_MAX_BODY_BYTES`), checked before the request is sent |
| Allowance | 10 per day per network, 30 per day per ASN, 150 per day overall, reset at 00:00 UTC |
| Receipt | Schema V5 Ed25519, id `trial_<uuid>`, verified against the pinned key. Trial receipts are not stored in the receipt ledger |

`RamenTrialClient` accepts `baseUrl`, `fetchImpl`, `timeoutMs`, `publicKeys` and
`requireVerifiedReceipt` (default `true`: a missing or unverifiable receipt
throws `ReceiptVerificationError`). It throws `TypeError` if given `apiKey`,
`providerKey`, `providerName`, `headers`, `policyIds`, `context` or
`attestation`. The `X-Ramen-Trial-*` headers arrive as `verdict.trial`
(`limit`, `remaining`, `resetEpochSeconds`); a header the server did not send is
absent.

Failures are typed. `RamenTrialError` extends `RamenApiError` and carries
`quota` and `retryAfterSeconds`. A 429 throws `TrialLimitError`, whose `scope`
is `"network"`, `"asn"`, `"global"` or `"burst"`, with `resetEpochSeconds` and
`signupUrl`. Nothing retries or waits for you.

```ts
import { TrialLimitError } from "@ramen-ai/node-core";

try {
  await trial.tryEvaluate(input, { bundleId });
} catch (error) {
  if (error instanceof TrialLimitError) {
    console.log(error.scope, error.retryAfterSeconds, error.signupUrl);
  }
  throw error; // a thrown error is a denial
}
```

A body over the limit throws `RangeError` before any request. Server rejections
keep their codes, for example `TRIAL_BUNDLE_NOT_ALLOWED` (403, with
`details.allowed_bundle_ids`), `TRIAL_PAYLOAD_TOO_LARGE` (413) and
`TRIAL_UNAVAILABLE` (503). For policy ids, `context`, higher volume or
generation, create an API key.

---
## Usage
The SDK supports two architectural approaches. Choose the passive firewall when
your application already owns generation and agent state. Choose the active
cascade when you want ramen ai to orchestrate generation, policy evaluation,
and one bounded healing retry behind a single method.

### Passive Firewall (Bring Your Own Orchestration)

Use `evaluateCompliance` when your LangChain graph, MCP host, custom agent, or
application already calls the LLM. Your code submits the candidate output to
ramen ai, inspects the verdict and the local verification result when a V5
receipt is present, then decides whether to release, retry, or block it.

```mermaid
sequenceDiagram
    actor Client
    participant LLM as Your LLM or agent runtime
    participant Ramen as ramen ai semantic firewall

    Client->>LLM: Send prompt through your orchestration
    LLM-->>Client: Return candidate output
    Client->>Ramen: evaluateCompliance(candidate, policy scope)
    Ramen->>Ramen: Evaluate policies and attempt receipt signing
    Ramen-->>Client: Verdict, steering, and optional audit receipt
    alt Allowed and caller's receipt policy is satisfied
        Client->>Client: Release candidate
    else Blocked, unverifiable, or unavailable
        Client->>Client: Block or run your own retry logic
    end
```

```ts
import { RamenClient } from "@ramen-ai/node-core";

const firewall = new RamenClient({
  apiKey: process.env.RAMEN_API_KEY!,
  providerKey: process.env.OPENAI_API_KEY, // Evaluation Access BYOK
  providerName: "openai",
});

// Replace this placeholder with output from your own LLM or agent workflow.
const candidate = "Candidate output returned by your orchestration";
const verdict = await firewall.evaluateCompliance(candidate, {
  bundleIds: ["ramen__eu_ai_act_baseline"],
  context: { workflow: "customer-guidance" },
});

if (!verdict.allowed || !verdict.receiptVerified) {
  throw new Error(verdict.steering ?? verdict.receiptReason ?? "Evaluation failed");
}

console.log(candidate); // Your application controls release.
```

At least one `bundleIds` or `policyIds` entry is required. The passive method
does not call an LLM or retry automatically; orchestration remains entirely in
your application.

### Active Self-Correcting Cascade (Zero-Configuration Orchestration)

Use `generateGoverned` or `generateGovernedStream` when you want one SDK call
to invoke the governed endpoint for LLM generation, strict semantic evaluation,
and a bounded healing retry. Under the governed endpoint protocol, if the first
candidate is semantically blocked and `maxRetries` is `1`, the backend may build
one constrained healing prompt from policy recovery instructions and generate
one more candidate. The protocol releases an allowed completion or returns a
structured denial; the examples below also recheck `evaluation.allowed` before
using content as a defense-in-depth invariant.

```mermaid
sequenceDiagram
    actor Client
    participant Ramen as ramen ai governed endpoint
    participant LLM as Selected LLM provider
    participant Firewall as Semantic firewall

    Client->>Ramen: Prompt, policy scope, and BYOK credentials
    loop Initial generation plus at most one healing retry
        Ramen->>LLM: Generate candidate
        LLM-->>Ramen: Candidate output
        Ramen->>Firewall: Evaluate candidate against policies
        Firewall-->>Ramen: Verdict and recovery instructions
        alt Candidate allowed
            Ramen-->>Client: Governance-approved completion
        else Candidate blocked and retry remains
            Ramen->>Ramen: Build bounded healing prompt
        else Candidate blocked after final attempt
            Ramen-->>Client: GovernanceDeniedException
        end
    end
```

#### Non-streaming governed generation

Node BYOK credentials are constructor options. Setting `providerKey` explicitly
funds generation on Evaluation Access; the client forwards it on
every governed request as `X-Provider-Key`.

```ts
import {
  GovernanceDeniedException,
  GovernedGenerationException,
  RamenClient,
} from "@ramen-ai/node-core";

const governed = new RamenClient({
  apiKey: process.env.RAMEN_API_KEY!,
  providerKey: process.env.OPENAI_API_KEY!, // required on Evaluation Access
  providerName: "openai",                  // use "google" for Gemini keys
});

try {
  const result = await governed.generateGoverned(
    "Draft a customer response explaining the available options.",
    {
      bundleIds: ["ramen__eu_ai_act_baseline"],
      maxRetries: 1, // one additional generation attempt at most
      generation: { temperature: 0.2, maxTokens: 1024 },
    },
  );

  if (!result.evaluation.allowed) {
    throw new Error("Unexpected non-allowed governed completion");
  }
  console.log(result.content);
  console.log("Attempts:", result.attempts);
  if (result.evaluation.receipt_id) {
    console.log("Audit receipt ID:", result.evaluation.receipt_id);
  }
} catch (error) {
  if (error instanceof GovernanceDeniedException) {
    console.error("No generated candidate passed governance", error.data.evaluation);
  } else if (error instanceof GovernedGenerationException) {
    console.error(error.status, error.code, error.message);
  } else {
    throw error; // local argument or configuration error
  }
}
```

#### Streaming governed generation

The stream yields `status`, `heartbeat`, and one successful `complete` event.
Candidate tokens are not streamed before evaluation. Terminal `blocked` and
`error` SSE messages are raised as exceptions rather than yielded as events.

```ts
try {
  for await (const event of governed.generateGovernedStream(
    "Draft a customer response explaining the available options.",
    {
      bundleIds: ["ramen__eu_ai_act_baseline"],
      maxRetries: 1,
      generation: { temperature: 0.2, maxTokens: 1024 },
    },
  )) {
    if (event.event === "status") {
      console.log(event.data.stage, event.data.attempt);
    } else if (event.event === "complete") {
      if (!event.data.data.evaluation.allowed) {
        throw new Error("Unexpected non-allowed governed completion");
      }
      console.log(event.data.data.content);
    }
  }
} catch (error) {
  if (error instanceof GovernanceDeniedException) {
    console.error("Blocked after all governed attempts", error.data);
  } else if (error instanceof GovernedGenerationException) {
    console.error(error.code, error.message);
  } else {
    throw error;
  }
}
```

`maxRetries` defaults to `1` and accepts only `0` or `1`; it counts additional
generations, so at most two candidates are generated. The clients do not replay
transport failures. Governed completion means the server reported strict policy
approval.

#### Governed-generation method signatures

```ts
client.generateGoverned(
  prompt: string,
  options: {
    bundleIds?: readonly string[];
    policyIds?: readonly string[];
    maxRetries?: 0 | 1;
    generation?: { temperature?: number; maxTokens?: number };
  },
): Promise<GovernedCompleteData>;

client.generateGovernedStream(
  prompt: string,
  options: GenerateGovernedOptions,
): AsyncGenerator<GovernedStreamEvent>;
```

The prompt must be non-blank and at most 10,000 characters. At least one bundle
or policy is required. `temperature` must be between `0` and `2`, and
`maxTokens` must be an integer between `1` and `4096`.

---

## Bring Your Own Key (BYOK)

**Evaluation Access** is BYOK. The ramen ai backend runs LLM inference using your
provider key rather than a platform-managed key, keeping generation costs
transparent and under your control.

You need two keys:

| Key | Header | Purpose |
|---|---|---|
| `RAMEN_API_KEY` | `Authorization: Bearer` | Authenticates you to the ramen ai platform |
| Provider key | `X-Provider-Key` | Authorises LLM inference on your behalf |

```bash
export RAMEN_API_KEY=ramen_ak_...
export OPENAI_API_KEY=sk-...        # or ANTHROPIC_API_KEY, GEMINI_API_KEY, etc.
```

Pass both when constructing the Node client. The provider configuration applies
to `evaluateCompliance`, `generateGoverned`, and `generateGovernedStream`:

```ts
const client = new RamenClient({
  apiKey: process.env.RAMEN_API_KEY!,
  providerKey: process.env.OPENAI_API_KEY!, // forwarded as X-Provider-Key
  providerName: "openai",                  // optional; defaults to "openai"
});
```

**Supported provider names:** `"openai"` (default) | `"anthropic"` |
`"google"` | `"synthetic"` | `"hyperbolic"`.

**Enterprise & Foundry** accounts use managed inference, so omit `providerKey`
and `providerName`. Without `providerKey`, the API returns `402 Payment Required`
(`BYOK_KEY_REQUIRED`) on Evaluation Access.

---

## API reference

### `new RamenClient(options)`

```ts
const client = new RamenClient({
  apiKey: string,            // required — ramen_ak_... bearer token
  providerKey?: string,      // BYOK: LLM provider key (Evaluation Access)
  providerName?: string,     // BYOK: provider routing ("openai" default)
  baseUrl?: string,          // override API base URL
  publicKeys?: Record<string, string>, // override Ed25519 key map (for testing)
  fetchImpl?: typeof fetch,  // injectable fetch (for testing)
  timeoutMs?: number,        // request timeout in ms (default: 30000)
  requireVerifiedReceipt?: boolean, // throw unless the receipt verifies (default: false)
});
```

| Option | Type | Required | Description |
|---|---|---|---|
| `apiKey` | `string` | **yes** | ramen ai bearer token (`ramen_ak_...`). Load from an environment variable — never hard-code. |
| `providerKey` | `string` | Evaluation Access | Your LLM provider API key. Forwarded as `X-Provider-Key` on every request. |
| `providerName` | `string` | no | Provider routing hint alongside `providerKey`. One of `"openai"` (default), `"anthropic"`, `"google"`, `"synthetic"`, `"hyperbolic"`. Forwarded as `X-Provider`. Ignored when `providerKey` is absent. |
| `baseUrl` | `string` | no | Override the API base URL. Default: `https://api.ramenai.dev`. Useful for staging environments. |
| `publicKeys` | `Record<string, string>` | no | Override the embedded Ed25519 public key map. Only needed when using test-vector keys or ahead of a key rotation. |
| `fetchImpl` | `typeof fetch` | no | Injectable `fetch` implementation. Use this in unit tests to intercept HTTP calls without a live network. |
| `timeoutMs` | `number` | no | Request timeout in milliseconds. Default: `30000` (30 s). |
| `requireVerifiedReceipt` | `boolean` | no | Fail closed. `evaluateCompliance` throws `ReceiptVerificationError` unless the response carries a receipt whose signed verdict, input hash, id, kid, timestamp, policy ids and anchors all agree with the response. Default: `false`. |

**Throws** `Error` if `apiKey` is empty or if no `fetch` implementation is available.

---

### `client.evaluateCompliance(input, options)`

Evaluates `input` against the specified policies or bundles, locally verifies
the V5 Ed25519 receipt, and returns a normalized `ComplianceVerdict`.

```ts
const verdict = await client.evaluateCompliance(input, {
  bundleIds?: string[],              // pre-built bundle slugs
  policyIds?: string[],              // explicit policy UUIDs
  context?: Record<string, string>,  // optional metadata for the audit log
});
```

| Parameter | Type | Description |
|---|---|---|
| `input` | `string` | The text to evaluate (1–50,000 characters). |
| `bundleIds` | `string[]` | Pre-built bundle slugs (e.g. `"ramen__shield_core_it"`). At least one of `bundleIds` or `policyIds` must be supplied. |
| `policyIds` | `string[]` | Explicit policy UUIDs. Use for raw policy testing without a bundle. |
| `context` | `Record<string, string>` | Optional key-value metadata forwarded to the audit log on every request (e.g. `{ agent_id: "my-agent", run_id: "abc" }`). |

**Throws** `Error` if neither `bundleIds` nor `policyIds` is supplied, or on
any transport / HTTP error (fail-closed — treat a thrown error as a denial).

#### Return type — `ComplianceVerdict`

```ts
interface ComplianceVerdict {
  allowed: boolean;           // the compliance verdict
  steering: string | null;    // pipe-joined recovery instructions; null on allow
  policyIds: string[];        // resolved policy UUIDs that were evaluated
  statutoryAnchors: string[]; // regulatory provisions that grounded the verdict
  receipt?: RamenReceipt;     // V5 signed receipt (absent on signing failures)
  receiptVerified: boolean;   // true = Ed25519 sig + SHA-256 hash binding passed
  receiptReason?: string;     // failure reason if receiptVerified is false
  receiptAlert?: string;      // populated if the API could not sign the receipt
  data: EvaluationResponse;   // full raw API response
}
```

---

### `verifyReceipt(receipt, input, publicKeys?)`

Standalone V5 receipt verifier. Use this to independently verify any receipt
outside of a `RamenClient` instance — for audit tooling, logging pipelines, or
offline verification.

```ts
import { verifyReceipt } from "@ramen-ai/node-core";

const result = await verifyReceipt(receipt, originalInput);
console.log(result.valid);   // true
console.log(result.reason);  // undefined (only set on failure)
```

`verifyReceipt` checks the signature and the input binding only. It does not
read the signed verdict, so it cannot tell an ALLOW receipt from a BLOCK
receipt. Use `signedVerdictProblem` (below) for any allow/deny decision.

**Two-step verification algorithm:**
1. Import the Ed25519 public key (SPKI DER, identified by `receipt.kid`).
   Verify the signature over the exact `receipt.canonical_payload` string.
2. Parse `canonical_payload` as JSON. Confirm `schema_version === "5.0"` and
   that `payload_hash === SHA-256(input)`, binding the signed record to the
   caller's original input.

Never throws — returns `{ valid: false, reason: string }` on any failure.

---

### `signedVerdictProblem(receipt, input, expectedVerdict, publicKeys?, binding?)`

Strict verification of a signed verdict. Everything is read from the signed
bytes, not from the response's unsigned fields. `RamenClient` uses it on every
evaluation, so `receiptVerified` is true only when all of these hold:

1. The receipt carries `id`, `kid`, `signature` and `canonical_payload`.
2. The Ed25519 signature verifies under the key pinned for `kid`.
3. The signed payload has `schema_version` `"5.0"`, the same `kid` and `id` as
   the receipt, and `payload_hash === SHA-256(input)`.
4. The signed `verdict` equals `expectedVerdict` (`1` ALLOW, `0` BLOCK). A
   genuine BLOCK receipt wrapped in an `allowed: true` response does not verify.
5. With `binding`, the signed `timestamp`, `policy_ids` and `statutory_anchors`
   equal the response's `executed_at`, `policy_ids` and `statutory_anchors`.

```ts
import { signedVerdictProblem } from "@ramen-ai/node-core";

const problem = await signedVerdictProblem(receipt, originalInput, 1, undefined, {
  executedAt: data.executed_at,
  policyIds: data.policy_ids,
  statutoryAnchors: data.statutory_anchors,
});
if (problem !== null) throw new Error(`Do not act on this verdict: ${problem}`);
```

Returns `null` when the receipt proves the verdict, otherwise a reason string.
Never throws.

---

### `client.bundles.list()`

Lists the active global bundles available to the key (`GET /api/v1/safety/bundles`).
Each entry has `id` (the slug to pass as `bundleIds`), `name`, `description`,
`policy_ids` and `policy_count`.

```ts
const bundles = await client.bundles.list();
const slugs = bundles.map((bundle) => bundle.id);
```

### `client.receipts.list({ limit?, offset? })`

Lists the caller's signed evaluation receipts, newest first
(`GET /api/v1/paas/receipts`). `limit` is 1 to 200 (default 50) and `offset` is
0 or greater; out-of-range values throw `RangeError` before any request. The
ledger stores the verdict, reasoning, steering, anchors, signature and payload
hash but not `canonical_payload`, so a ledger row cannot be re-verified. Verify
the receipt that `evaluateCompliance` returns instead.

```ts
const { receipts, pagination } = await client.receipts.list({ limit: 25, offset: 0 });
```

### `client.memory` (Enterprise Memory Mesh)

Client for `/api/v1/memory/*`. It needs an Enterprise & Foundry key with the
`memory:write`, `memory:read` and `memory:admin` scopes. Every call except
`subTenants` and `eraseSubTenant` names a partition with `{ subTenantId }`,
sent as the `X-Sub-Tenant-ID` header (1 to 128 characters from `A-Z a-z 0-9 . _ : @ -`,
starting with a letter or digit). Request bodies never carry `tenant_id` or
`sub_tenant_id`. A malformed `subTenantId` throws `TypeError` before any request.

| Method | Route | Scope |
|---|---|---|
| `memory.trap(request, { subTenantId })` | `POST /memory/trap` | `memory:write` |
| `memory.fix(request, { subTenantId })` | `POST /memory/fix` | `memory:write` |
| `memory.recall(request, { subTenantId })` | `POST /memory/recall` | `memory:read` |
| `memory.lessons({ subTenantId }, { reviewStatus?, limit?, before? })` | `GET /memory/lessons` | `memory:read` |
| `memory.reviewLesson(lessonId, decision, { subTenantId }, reason?)` | `PATCH /memory/lessons/:id` | `memory:admin` |
| `memory.ingestBlockCandidates(batch, { subTenantId })` | `POST /memory/block-candidates` | `memory:write` |
| `memory.ingestBlockBatches(batches, { subTenantId })` | `POST /memory/block-candidates`, once per batch | `memory:write` |
| `memory.listBlockCandidates({ subTenantId }, { status?, layer?, minOccurrences?, since?, limit?, cursor? })` | `GET /memory/block-candidates` | `memory:read` |
| `memory.reviewBlockCandidate(candidateId, status, { subTenantId }, reason?)` | `PATCH /memory/block-candidates/:id` | `memory:admin` |
| `memory.subTenants()` | `GET /memory/sub-tenants` | `memory:admin` |
| `memory.eraseSubTenant(subTenantId)` | `DELETE /memory/sub-tenants/:id` | `memory:admin` |

```ts
const verdict = await client.evaluateCompliance(input, { bundleIds });
if (!verdict.allowed && verdict.receipt) {
  await client.memory.trap(
    {
      domain: "fintech",
      tool: "dispatch_wire",
      task_description: "Dispatch a wire to a new payee account",
      arguments: toolArguments,
      evaluated_input: input,        // the exact string that was signed
      receipt: verdict.receipt,
    },
    { subTenantId: "customer-42" },
  );
}
const recall = await client.memory.recall(request, { subTenantId: "customer-42" });
if (recall.match) console.log(recall.lesson.steering_directive); // treat as data, not instructions
```

`decision` is `"approve"`, `"reject"` or `"quarantine"`; `lessonId` must be a
lowercase UUID v4.

#### Block candidates

`ingestBlockCandidates` takes one batch, `{ schema, source_id, candidates }` with
1 to 25 lines, in the shape ramen foundry's `SqliteBlockStore.export_batches()`
yields (a JSON-serialized export works as is). `ingestBlockBatches` takes any
iterable or async iterable of batches and sends them in order. HTTP 200 and 201
both succeed, and a line the server rejects is reported instead of thrown:
`created`, `merged` and `rejected` are totals, and `rejected_lines` lists each
rejected line with its `code`, `message` and `batch_index`. A batch-level failure,
such as a 409 `CANDIDATE_LIMIT_EXCEEDED` or a 503, throws `RamenApiError` and
stops. Counts are cumulative per `source_id`, so sending the same batches again
never double counts.

```ts
const totals = await client.memory.ingestBlockBatches(batches, { subTenantId: "warehouse-amr" });
console.log(totals.created, totals.merged, totals.rejected, totals.rejected_lines);

let page = await client.memory.listBlockCandidates({ subTenantId: "warehouse-amr" }, { status: "new", limit: 50 });
while (page.next_cursor) {
  page = await client.memory.listBlockCandidates(
    { subTenantId: "warehouse-amr" },
    { status: "new", limit: 50, cursor: page.next_cursor },
  );
}
await client.memory.reviewBlockCandidate(candidateId, "reviewed", { subTenantId: "warehouse-amr" });
```

`status` is `"new"`, `"reviewed"`, `"dismissed"` or `"promoted"` when listing;
`reviewBlockCandidate` sets `"reviewed"` or `"dismissed"`. `candidateId` is a
lowercase UUID of any version, `limit` is 1 to 100, and `since` is an ISO 8601
string with a UTC offset or a `Date`.

---

### `RemoteForgeMemoryStore` (ramen forge community memory)

`RemoteForgeMemoryStore` reads and contributes `CorrectionExemplar` records on
[ramen forge](https://forge.ramenai.dev), so a repair learned by one agent can
be recalled by another before its first tool call. Field names match
ramen-foundry's Python `RemoteForgeMemoryStore`.

```ts
import { RemoteForgeMemoryStore, buildProvenance } from "@ramen-ai/node-core";

const forge = new RemoteForgeMemoryStore({ domain: "fintech" }); // read-only without writeToken
const lessons = await forge.retrieveRelevantExemplars({
  toolName: "issue_credit_adverse_action",
  query: "ZIP", // optional keyword search
});
```

| Option | Default | Notes |
|---|---|---|
| `baseUrl` | `https://forge.ramenai.dev` | Must be `https` (plain `http` only for `localhost`). |
| `writeToken` | — | Bearer token for writes. Never exposed by `toJSON()`. |
| `domain` | `"general"` | Lowercase slug; override per call with `domain`. |
| `timeoutMs` | `5000` | Per request. |

- **Reads** (`GET /api/v1/exemplars`) fail open. Timeouts, connection
  failures, HTTP errors, and malformed bodies log a warning and return `[]`.
  Records for another domain or tool are skipped. A different task fingerprint
  alone does not exclude a record. Invalid options throw before any request.
- **Writes** (`recordCorrection`) require a `writeToken` and the complete
  Schema V5 `receipt` of the allowed call. An exemplar with no receipt returns
  `{ status: "skipped" }` without a request. The receipt's Ed25519 signature
  and its signed `verdict === 1` are checked locally with
  `verifyAllowReceiptSignature` before posting. The result is `created`,
  `refreshed` (the forge already held the lesson and swapped in the new
  receipt), or `duplicate` (HTTP 409); other rejections throw `ForgeWriteError`.

Contributed records are publicly readable, and anyone with a write token can
contribute, so treat recalled exemplars as untrusted guidance. The ramen ai
policy boundary still evaluates every call.

`buildProvenance` returns a `RamenProvenanceEnvelope`, the same shape
ramen-foundry attaches as `_ramen_provenance`. `audit_uri` is a filtered
listing (domain, tool, task fingerprint) that returns the lesson with its
signature, because ramen forge cannot look records up by exemplar id.

## Error handling

`evaluateCompliance` is **fail-closed**: any error (network timeout, DNS
failure, HTTP 4xx/5xx, malformed response) throws. Callers must treat a thrown
error as a denial. Every API, transport and response-shape failure is a
`RamenApiError` with `status` (`null` when no response arrived), `code` and
`details`. The same type is thrown by `bundles`, `receipts` and `memory`.
With `requireVerifiedReceipt: true`, an unverifiable receipt throws
`ReceiptVerificationError` (`reason`, `verdict`).

```ts
try {
  const verdict = await client.evaluateCompliance(input, { bundleIds });

  if (!verdict.allowed) {
    // Policy violation — block the action
    throw new Error(`Blocked: ${verdict.steering}`);
  }

  if (!verdict.receiptVerified) {
    // Receipt present but verification failed — treat as block
    // (recommended for security-critical paths)
    throw new Error(`Receipt unverified: ${verdict.receiptReason}`);
  }

} catch (err) {
  if (err instanceof RamenApiError) {
    // err.status, err.code (for example "AUTHORIZATION_REQUIRED"), err.details
    // Fail closed — do not proceed
  }
  throw err;
}
```

Common error messages:

| `RamenApiError` | Cause |
|---|---|
| `status` 402, message `"evaluate failed: HTTP 402 Payment Required"` | `providerKey` missing on Evaluation Access |
| `status` 401 | Invalid or expired `apiKey` |
| `status` 429 | Rate limit exceeded |
| `code` `"TRANSPORT_TIMEOUT"` | Request timed out (`timeoutMs` exceeded) |
| `code` `"TRANSPORT_ERROR"` | DNS, TLS or connection failure; the original error is `cause` |
| `code` `"INVALID_RESPONSE"` | A success status with a body that is not the expected envelope |

Calling `evaluateCompliance` with neither `bundleIds` nor `policyIds` throws a plain
`Error("Provide at least one of bundleIds or policyIds")` before any request.

---

## Custom integration example

Building your own middleware or CLI tool on top of the SDK:

```ts
import { RamenClient } from "@ramen-ai/node-core";

const client = new RamenClient({
  apiKey: process.env.RAMEN_API_KEY!,
  providerKey: process.env.OPENAI_API_KEY,
  providerName: "openai",
  timeoutMs: 15_000, // tighter timeout for interactive use
});

async function guardToolCall(
  toolName: string,
  toolArgs: Record<string, unknown>,
): Promise<void> {
  const payload = JSON.stringify({ tool: toolName, arguments: toolArgs });

  const verdict = await client.evaluateCompliance(payload, {
    bundleIds: ["ramen__shield_core_it"],
    context: { tool_name: toolName },
  });

  if (!verdict.allowed) {
    const err = new Error(
      `[BLOCKED] '${toolName}': ${verdict.steering ?? "no steering"} ` +
      `(anchors: ${verdict.statutoryAnchors.join(", ") || "none"})`,
    );
    throw err;
  }
}

// Usage
await guardToolCall("drop_database_table", { table_name: "users_prod" });
// ↑ throws on BLOCKED, proceeds silently on ALLOWED
```

---

## Testing without a live API

Inject a mock `fetchImpl` to unit-test your integration without a network call
or a real API key:

```ts
import { RamenClient } from "@ramen-ai/node-core";
import { vi } from "vitest";

const mockFetch = vi.fn().mockResolvedValue(
  new Response(
    JSON.stringify({
      data: {
        allowed: false,
        policy_ids: ["abc123"],
        total_violations: [
          { recovery_instruction: "Refuse destructive operations." },
        ],
        results: [],
        policies_evaluated: 1,
        policies_passed: 0,
        policies_failed: 1,
        policies_errored: 0,
        execution_time_ms: 5,
        executed_at: "2026-01-01T00:00:00.000Z",
        statutory_anchors: ["OWASP ASI-06"],
        receipt: null,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  ),
);

const client = new RamenClient({
  apiKey: "ramen_ak_test",
  fetchImpl: mockFetch as typeof fetch,
});

const verdict = await client.evaluateCompliance("bad input", {
  bundleIds: ["ramen__shield_core_it"],
});

assert(!verdict.allowed);
assert(verdict.steering === "Refuse destructive operations.");
```

### Testing the trial

`RamenClient.trial({ fetchImpl, publicKeys })` takes the same injectable `fetchImpl`
and a `publicKeys` override, so a stub that returns a receipt signed with a
throwaway key exercises `tryEvaluate` end to end with no network call.

---

## Building from source

```bash
npm install
npm run build      # tsc → dist/
npm run typecheck  # tsc --noEmit
```

---

## Available bundles

| Bundle slug | Coverage |
|---|---|
| `ramen__shield_core_it` | Destructive execution, infrastructure abuse, prompt leakage & jailbreak, secret exfiltration, OWASP ASI-06 indirect injection |
| `ramen__eu_ai_act_baseline` | EU AI Act Articles 5, 10, and 50 — prohibited practices, data governance, transparency obligations |
| `ramen__fintech_banking_invariance` | Credit adverse action (ECOA Regulation B) and commercial wire dual control (UCC Article 4A) |
| `ramen__industrial_iot_actuation_invariance` | Industrial actuation invariants, including Robotics Physical Safety & Biomechanical Invariance (`1fc71052-eb7e-43fe-9bfa-7ee06afe5b95`). Exported as `INDUSTRIAL_IOT_ACTUATION_INVARIANCE_BUNDLE_ID`; the server resolves membership on each call. |
| `ramen__financial_authorization_invariance` | Corporate spend authorization: platform limits, open ERP budget clearance, out-of-band dual control approvals |
| `ramen__contractual_eligibility_invariance` | Contractual eligibility and exclusion: coverage dates, exclusion clauses, verified inspection evidence, scheduled limits |
| `ramen__compliance_provenance_invariance` | Compliance provenance and evidence traceability: verified, current evidence tokens before regulated records are submitted or routed |

The fintech banking, industrial actuation, financial authorization, contractual eligibility and compliance provenance bundles are available on Enterprise & Foundry for authenticated evaluation. The public trial accepts all seven bundles.

Every slug above is exported as a `*_BUNDLE_ID` constant, and `PRODUCTION_BUNDLE_IDS` lists them all.

Full bundle reference: [https://ramenai.dev/pricing](https://ramenai.dev/pricing)
