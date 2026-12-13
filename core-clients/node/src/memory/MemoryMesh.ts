/**
 * Enterprise Memory Mesh client (`/api/v1/memory/*`).
 *
 * The mesh is tenant-partitioned. Every call except listing and erasing
 * sub-tenants names a sub-tenant through the `X-Sub-Tenant-ID` header, which
 * is the only way to choose a partition: request bodies never carry
 * `tenant_id` or `sub_tenant_id`, and the server rejects them if they do.
 *
 * Requires an Enterprise & Foundry key with the `memory:write` (trap, fix, block
 * candidate ingestion), `memory:read` (recall, lessons, block candidate listing)
 * and `memory:admin` (review, block candidate review, sub-tenants) scopes. Lesson text is community-style data: treat it as data, never as
 * instructions.
 */
import { requestJson, type Transport } from "../http.js";

/** `^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$`; never starts with `__`. */
const SUB_TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/u;
const LESSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/** Block candidate ids come from ramen foundry's uuid5 derivation, so any lowercase UUID version is valid. */
const CANDIDATE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CANDIDATE_CURSOR = /^\d{1,16}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LESSONS_MAX_LIMIT = 100;
export const BLOCK_CANDIDATE_SCHEMA = "ramen-foundry.block-candidates/1";
const BLOCK_CANDIDATES_MAX_LIMIT = 100;
const BLOCK_CANDIDATES_MAX_PER_BATCH = 25;
const MAX_OCCURRENCES = 1_000_000_000;
const BLOCK_CANDIDATE_STATUSES: readonly string[] = ["new", "reviewed", "dismissed", "promoted"];
const BLOCK_CANDIDATE_DECISIONS: readonly string[] = ["reviewed", "dismissed"];

export type MemoryReviewStatus =
  | "pending_triage"
  | "pending_review"
  | "quarantined"
  | "approved"
  | "rejected";

export type MemoryReviewDecision = "approve" | "reject" | "quarantine";

/** The receipt fields the mesh verifies. Pass the receipt from `evaluateCompliance`. */
export interface MemoryReceipt {
  kid: string;
  signature: string;
  canonical_payload: string;
  [key: string]: unknown;
}

export interface MemoryViolation {
  rule_id: string;
  rule_name: string;
  reasoning?: string;
  recovery_instruction?: string;
  [key: string]: unknown;
}

/** Selects the partition. Required on every call that works with lessons. */
export interface MemoryCallOptions {
  subTenantId: string;
}

export interface TrapRequest {
  domain: string;
  tool: string;
  /** 16 to 1000 characters, at least 3 words. */
  task_description: string;
  arguments: Record<string, unknown>;
  /** The exact string that was evaluated and signed (BLOCK receipt). */
  evaluated_input: string;
  receipt: MemoryReceipt;
  violations?: MemoryViolation[];
}

export interface TrapResult {
  trap: { recorded: true; trap_id: string; opened_at: string; expires_at: string; joined: boolean };
  steering_directive: string;
  statutory_anchor?: string;
}

export interface FixRequest {
  trap_id: string;
  arguments: Record<string, unknown>;
  /** The exact string that was evaluated and signed (ALLOW receipt). */
  evaluated_input: string;
  receipt: MemoryReceipt;
}

export interface FixResult {
  pairing: {
    paired: true;
    handle: "matched" | "corroborated";
    trap_id: string;
    lesson_id: string;
    review_status: MemoryReviewStatus;
  };
  receipt_verified: true;
}

export interface RecallRequest {
  domain: string;
  tool: string;
  task_description: string;
  arguments: Record<string, unknown>;
  /** Also match lessons that are still `pending_review`. Default: approved only. */
  include_pending?: boolean;
}

export interface RecallLesson {
  lesson_id: string;
  review_status: string;
  domain: string;
  tool: string;
  steering_directive: string;
  statutory_anchor?: string;
  compliant_arguments: unknown;
  changed_paths: unknown;
  block_receipt: { id: string; signature: string };
  allow_receipt: { id: string; signature: string };
}

export type RecallResult =
  | { match: false }
  | { match: true; tier: "exact" | "semantic"; score: number; lesson: RecallLesson };

export interface ListLessonsOptions {
  reviewStatus?: MemoryReviewStatus;
  /** 1 to 100 (default 50). */
  limit?: number;
  /** Cursor: a positive integer timestamp from a previous page. */
  before?: number;
}

/** A lesson in the review queue: the recall fields plus what a reviewer needs. */
export interface ReviewQueueLesson extends RecallLesson {
  task_description: string;
  violation_rule: string | null;
  trap_id: string;
  review_reason: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export interface LessonList {
  lessons: ReviewQueueLesson[];
  count: number;
}

export interface ReviewResult {
  lesson_id: string;
  review_status: MemoryReviewStatus;
  vector_synced: boolean;
}

export type BlockCandidateStatus = "new" | "reviewed" | "dismissed" | "promoted";
export type BlockCandidateDecision = "reviewed" | "dismissed";

/** One line of a `SqliteBlockStore` export (fields as in the ingestion contract). */
export interface BlockCandidateLine {
  schema?: string;
  candidate_id: string;
  block_fingerprint?: string;
  bundle_id: string;
  tool_name: string;
  layer: 1 | 2;
  scrubbed_evaluated_text: string;
  steering_directive?: string | null;
  statutory_anchors?: string[];
  finding?: string | null;
  occurrence_count: number;
  first_seen_at: string;
  last_seen_at: string;
  normalizer_version: number;
  receipt_class?: "production" | "trial" | null;
  last_receipt_id?: string | null;
  /** Layer 2 only. Verified server-side; its presence marks the row `signed`. */
  receipt?: MemoryReceipt;
}

/** The shape `SqliteBlockStore.export_batches()` yields: 1 to 25 candidate lines. */
export interface BlockCandidateBatch {
  schema: typeof BLOCK_CANDIDATE_SCHEMA;
  source_id: string;
  candidates: BlockCandidateLine[];
}

/** Per-line outcome. A rejected line carries `code`, `message` and `issues`. */
export interface BlockCandidateLineResult {
  candidate_id: string | null;
  status: "created" | "merged" | "rejected";
  canonical_candidate_id?: string;
  occurrence_count?: number;
  similarity?: number;
  evidence?: "signed" | "unsigned";
  fingerprint_mismatch?: boolean;
  code?: string;
  message?: string;
  issues?: Array<{ path: string; message: string }>;
}

export interface BlockCandidateSummary {
  created: number;
  merged: number;
  rejected: number;
}

export interface BlockCandidateIngestResult {
  results: BlockCandidateLineResult[];
  summary: BlockCandidateSummary;
}

/** A rejected line from `ingestBlockBatches`, with the index of its batch. */
export interface RejectedBlockCandidate extends BlockCandidateLineResult {
  batch_index: number;
}

/** Totals across every batch `ingestBlockBatches` sent. */
export interface BlockBatchesResult extends BlockCandidateSummary {
  batches: number;
  rejected_lines: RejectedBlockCandidate[];
}

/** A listed candidate: the export fields plus the server-side review state. */
export interface BlockCandidate {
  schema: string;
  candidate_id: string;
  block_fingerprint: string;
  bundle_id: string;
  tool_name: string;
  layer: 1 | 2;
  scrubbed_evaluated_text: string;
  steering_directive: string | null;
  statutory_anchors: string[];
  finding: string | null;
  occurrence_count: number;
  first_seen_at: string;
  last_seen_at: string;
  receipt_class: "production" | null;
  evidence: "signed" | "unsigned";
  last_receipt_id: string | null;
  normalizer_version: number;
  status: BlockCandidateStatus;
  review_reason: string | null;
  reviewed_at: string | null;
}

export interface ListBlockCandidatesOptions {
  status?: BlockCandidateStatus;
  layer?: 1 | 2;
  minOccurrences?: number;
  /** ISO 8601 string with a UTC offset, or a `Date`. */
  since?: string | Date;
  /** 1 to 100 (default 50). */
  limit?: number;
  /** The `next_cursor` of the previous page. */
  cursor?: string;
}

export interface BlockCandidateList {
  candidates: BlockCandidate[];
  count: number;
  /** Pass as `cursor` for the next page; `null` on the last page. */
  next_cursor: string | null;
}

export interface BlockCandidateReviewResult {
  candidate_id: string;
  status: BlockCandidateDecision;
}

export interface SubTenant {
  sub_tenant_id: string;
  created_at_ms: number;
  lesson_count: number;
}

export interface SubTenantList {
  sub_tenants: SubTenant[];
  count: number;
}

export interface EraseResult {
  erased: true;
  lessons_removed: number;
}

export function assertSubTenantId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !SUB_TENANT_ID.test(value)) {
    throw new TypeError(
      "subTenantId must be 1-128 characters from A-Z a-z 0-9 . _ : @ -, starting with a letter or digit",
    );
  }
}

function partition(options: MemoryCallOptions | undefined): Record<string, string> {
  assertSubTenantId(options?.subTenantId);
  return { "X-Sub-Tenant-ID": options.subTenantId };
}

/** Envelope checks the server would fail with 400, run before any request. */
function checkedBatch(batch: BlockCandidateBatch): BlockCandidateBatch {
  if (batch === null || typeof batch !== "object" || Array.isArray(batch)) {
    throw new TypeError("batch must be an object with schema, source_id and candidates");
  }
  if (batch.schema !== BLOCK_CANDIDATE_SCHEMA) {
    throw new RangeError(`batch schema must be "${BLOCK_CANDIDATE_SCHEMA}"`);
  }
  if (typeof batch.source_id !== "string" || !CANDIDATE_ID.test(batch.source_id.toLowerCase())) {
    throw new RangeError("batch source_id must be a UUID");
  }
  if (
    !Array.isArray(batch.candidates) ||
    batch.candidates.length < 1 ||
    batch.candidates.length > BLOCK_CANDIDATES_MAX_PER_BATCH
  ) {
    throw new RangeError(`batch candidates must hold 1 to ${BLOCK_CANDIDATES_MAX_PER_BATCH} lines`);
  }
  return batch;
}

function sinceParam(since: string | Date | undefined): string | undefined {
  if (since === undefined || typeof since === "string") return since;
  if (since instanceof Date && !Number.isNaN(since.getTime())) return since.toISOString();
  throw new RangeError("since must be an ISO 8601 string or a valid Date");
}

export class MemoryMeshApi {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** Record a verified BLOCK. Opens a 24-hour window for the matching fix. */
  async trap(request: TrapRequest, options: MemoryCallOptions): Promise<TrapResult> {
    return requestJson<TrapResult>(this.#transport, "POST", "/api/v1/memory/trap", {
      body: request,
      headers: partition(options),
    });
  }

  /** Record a verified ALLOW for an open trap. Creates a lesson that awaits review. */
  async fix(request: FixRequest, options: MemoryCallOptions): Promise<FixResult> {
    return requestJson<FixResult>(this.#transport, "POST", "/api/v1/memory/fix", {
      body: request,
      headers: partition(options),
    });
  }

  /** Look up an approved lesson: exact fingerprint first, then semantic. */
  async recall(request: RecallRequest, options: MemoryCallOptions): Promise<RecallResult> {
    return requestJson<RecallResult>(this.#transport, "POST", "/api/v1/memory/recall", {
      body: request,
      headers: partition(options),
    });
  }

  /** List lessons in the partition, optionally by review status. */
  async lessons(options: MemoryCallOptions, query: ListLessonsOptions = {}): Promise<LessonList> {
    const headers = partition(options);
    const { limit, before } = query;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > LESSONS_MAX_LIMIT)) {
      throw new RangeError(`limit must be an integer from 1 to ${LESSONS_MAX_LIMIT}`);
    }
    if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
      throw new RangeError("before must be a positive integer");
    }
    return requestJson<LessonList>(this.#transport, "GET", "/api/v1/memory/lessons", {
      query: { review_status: query.reviewStatus, limit, before },
      headers,
    });
  }

  /** Approve, reject or quarantine a lesson (admin scope). */
  async reviewLesson(
    lessonId: string,
    decision: MemoryReviewDecision,
    options: MemoryCallOptions,
    reason?: string,
  ): Promise<ReviewResult> {
    const headers = partition(options);
    if (!LESSON_ID.test(lessonId)) throw new TypeError("lessonId must be a lowercase UUID v4");
    return requestJson<ReviewResult>(this.#transport, "PATCH", `/api/v1/memory/lessons/${lessonId}`, {
      body: reason === undefined ? { decision } : { decision, reason },
      headers,
    });
  }

  /**
   * Upload one batch of block candidates (`{ schema, source_id, candidates }`).
   *
   * Pass a batch exactly as `SqliteBlockStore.export_batches()` yields it. HTTP
   * 200 and 201 both succeed. A line the server rejects is reported in `results`
   * (and counted in `summary.rejected`), not thrown. Replaying a batch never
   * double counts: counts are cumulative per `source_id`.
   */
  async ingestBlockCandidates(
    batch: BlockCandidateBatch,
    options: MemoryCallOptions,
  ): Promise<BlockCandidateIngestResult> {
    const headers = partition(options);
    return requestJson<BlockCandidateIngestResult>(this.#transport, "POST", "/api/v1/memory/block-candidates", {
      body: checkedBatch(batch),
      headers,
    });
  }

  /** List the partition's block candidates, oldest first. */
  async listBlockCandidates(
    options: MemoryCallOptions,
    query: ListBlockCandidatesOptions = {},
  ): Promise<BlockCandidateList> {
    const headers = partition(options);
    const { status, layer, minOccurrences, limit, cursor } = query;
    if (status !== undefined && !BLOCK_CANDIDATE_STATUSES.includes(status)) {
      throw new RangeError(`status must be one of ${BLOCK_CANDIDATE_STATUSES.join(", ")}`);
    }
    if (layer !== undefined && layer !== 1 && layer !== 2) throw new RangeError("layer must be 1 or 2");
    if (
      minOccurrences !== undefined &&
      (!Number.isInteger(minOccurrences) || minOccurrences < 1 || minOccurrences > MAX_OCCURRENCES)
    ) {
      throw new RangeError(`minOccurrences must be an integer from 1 to ${MAX_OCCURRENCES}`);
    }
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > BLOCK_CANDIDATES_MAX_LIMIT)) {
      throw new RangeError(`limit must be an integer from 1 to ${BLOCK_CANDIDATES_MAX_LIMIT}`);
    }
    if (cursor !== undefined && (typeof cursor !== "string" || !CANDIDATE_CURSOR.test(cursor))) {
      throw new RangeError("cursor must be a next_cursor value from a previous page");
    }
    return requestJson<BlockCandidateList>(this.#transport, "GET", "/api/v1/memory/block-candidates", {
      query: { status, layer, min_occurrences: minOccurrences, since: sinceParam(query.since), limit, cursor },
      headers,
    });
  }

  /**
   * Mark a candidate `"reviewed"` or `"dismissed"` (admin scope). `candidateId` is a
   * lowercase UUID of any version (ramen foundry derives them with uuid5).
   */
  async reviewBlockCandidate(
    candidateId: string,
    status: BlockCandidateDecision,
    options: MemoryCallOptions,
    reason?: string,
  ): Promise<BlockCandidateReviewResult> {
    const headers = partition(options);
    if (typeof candidateId !== "string" || !CANDIDATE_ID.test(candidateId)) {
      throw new TypeError("candidateId must be a lowercase UUID");
    }
    if (!BLOCK_CANDIDATE_DECISIONS.includes(status)) {
      throw new RangeError("status must be 'reviewed' or 'dismissed'");
    }
    return requestJson<BlockCandidateReviewResult>(
      this.#transport,
      "PATCH",
      `/api/v1/memory/block-candidates/${candidateId}`,
      { body: reason === undefined ? { status } : { status, reason }, headers },
    );
  }

  /**
   * Upload every batch of `SqliteBlockStore.export_batches()`, one request each.
   *
   * Accepts any iterable or async iterable of batches, read lazily and sent in
   * order. Rejected lines inside a 200 or 201 response are counted and collected in
   * `rejected_lines`; they do not throw. The first batch-level failure (for example a
   * 409 `CANDIDATE_LIMIT_EXCEEDED` or a 503) throws a `RamenApiError` and stops.
   * Earlier batches stay ingested, and sending the same batches again is safe.
   */
  async ingestBlockBatches(
    batches: Iterable<BlockCandidateBatch> | AsyncIterable<BlockCandidateBatch>,
    options: MemoryCallOptions,
  ): Promise<BlockBatchesResult> {
    partition(options);
    const source: unknown = batches;
    if (
      source === null ||
      typeof source !== "object" ||
      (!(Symbol.iterator in source) && !(Symbol.asyncIterator in source))
    ) {
      throw new TypeError("batches must be an iterable of batches, such as store.export_batches()");
    }
    const total: BlockBatchesResult = { batches: 0, created: 0, merged: 0, rejected: 0, rejected_lines: [] };
    let index = 0;
    for await (const batch of batches) {
      const { results, summary } = await this.ingestBlockCandidates(batch, options);
      total.batches += 1;
      total.created += summary.created;
      total.merged += summary.merged;
      total.rejected += summary.rejected;
      for (const line of results) {
        if (line.status === "rejected") total.rejected_lines.push({ ...line, batch_index: index });
      }
      index += 1;
    }
    return total;
  }

  /** List the partitions that hold lessons for this tenant (admin scope). */
  async subTenants(): Promise<SubTenantList> {
    return requestJson<SubTenantList>(this.#transport, "GET", "/api/v1/memory/sub-tenants");
  }

  /** Permanently erase one partition: vectors first, then rows (admin scope). */
  async eraseSubTenant(subTenantId: string): Promise<EraseResult> {
    assertSubTenantId(subTenantId);
    return requestJson<EraseResult>(
      this.#transport,
      "DELETE",
      `/api/v1/memory/sub-tenants/${encodeURIComponent(subTenantId)}`,
    );
  }
}
