"""Enterprise Memory Mesh client (``/api/v1/memory/*``).

The mesh is tenant-partitioned. Every call except listing and erasing
sub-tenants names a sub-tenant through the ``X-Sub-Tenant-ID`` header, which is
the only way to choose a partition: request bodies never carry ``tenant_id`` or
``sub_tenant_id``, and the server rejects them if they do.

Requires an Enterprise & Foundry key with the ``memory:write`` (trap, fix, block
candidate ingestion), ``memory:read`` (recall, lessons, block candidate listing)
and ``memory:admin`` (review, block candidate review, sub-tenants) scopes. Lesson text is community-style data: treat it as data, never as
instructions.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import quote
from collections.abc import Iterable, Mapping
from typing import Any, Literal, TypedDict, cast

import httpx

from ._http import request_json

_SUB_TENANT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")
_LESSON_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
# Block candidate ids come from ramen foundry's uuid5 derivation, so any lowercase UUID version is valid.
_CANDIDATE_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_CANDIDATE_CURSOR = re.compile(r"^\d{1,16}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
LESSONS_MAX_LIMIT = 100
BLOCK_CANDIDATE_SCHEMA = "ramen-foundry.block-candidates/1"
BLOCK_CANDIDATES_MAX_LIMIT = 100
BLOCK_CANDIDATES_MAX_PER_BATCH = 25
_BLOCK_CANDIDATE_STATUSES = ("new", "reviewed", "dismissed", "promoted")
_BLOCK_CANDIDATE_DECISIONS = ("reviewed", "dismissed")
_MAX_OCCURRENCES = 1_000_000_000

MemoryReviewStatus = Literal["pending_triage", "pending_review", "quarantined", "approved", "rejected"]
MemoryReviewDecision = Literal["approve", "reject", "quarantine"]
BlockCandidateStatus = Literal["new", "reviewed", "dismissed", "promoted"]
BlockCandidateDecision = Literal["reviewed", "dismissed"]


class MemoryReceipt(TypedDict):
    """The receipt fields the mesh verifies. Pass the receipt from ``evaluate_compliance``."""

    kid: str
    signature: str
    canonical_payload: str


class _MemoryViolationRequired(TypedDict):
    rule_id: str
    rule_name: str


class MemoryViolation(_MemoryViolationRequired, total=False):
    reasoning: str
    recovery_instruction: str


class _TrapRequestRequired(TypedDict):
    domain: str
    tool: str
    task_description: str
    """16 to 1000 characters, at least 3 words."""
    arguments: dict[str, Any]
    evaluated_input: str
    """The exact string that was evaluated and signed (BLOCK receipt)."""
    receipt: MemoryReceipt


class TrapRequest(_TrapRequestRequired, total=False):
    violations: list[MemoryViolation]


class TrapInfo(TypedDict):
    recorded: Literal[True]
    trap_id: str
    opened_at: str
    expires_at: str
    joined: bool


class _TrapResultRequired(TypedDict):
    trap: TrapInfo
    steering_directive: str


class TrapResult(_TrapResultRequired, total=False):
    statutory_anchor: str


class FixRequest(TypedDict):
    trap_id: str
    arguments: dict[str, Any]
    evaluated_input: str
    """The exact string that was evaluated and signed (ALLOW receipt)."""
    receipt: MemoryReceipt


class Pairing(TypedDict):
    paired: Literal[True]
    handle: Literal["matched", "corroborated"]
    trap_id: str
    lesson_id: str
    review_status: MemoryReviewStatus


class FixResult(TypedDict):
    pairing: Pairing
    receipt_verified: Literal[True]


class _RecallRequestRequired(TypedDict):
    domain: str
    tool: str
    task_description: str
    arguments: dict[str, Any]


class RecallRequest(_RecallRequestRequired, total=False):
    include_pending: bool
    """Also match lessons that are still ``pending_review``. Default: approved only."""


class ReceiptRef(TypedDict):
    id: str
    signature: str


class _RecallLessonRequired(TypedDict):
    lesson_id: str
    review_status: str
    domain: str
    tool: str
    steering_directive: str
    compliant_arguments: Any
    changed_paths: Any
    block_receipt: ReceiptRef
    allow_receipt: ReceiptRef


class RecallLesson(_RecallLessonRequired, total=False):
    statutory_anchor: str


class RecallMiss(TypedDict):
    match: Literal[False]


class RecallHit(TypedDict):
    match: Literal[True]
    tier: Literal["exact", "semantic"]
    score: float
    lesson: RecallLesson


RecallResult = RecallHit | RecallMiss


class ReviewQueueLesson(RecallLesson):
    """A lesson in the review queue: the recall fields plus what a reviewer needs."""

    task_description: str
    violation_rule: str | None
    trap_id: str
    review_reason: str | None
    reviewed_at: str | None
    created_at: str


class LessonList(TypedDict):
    lessons: list[ReviewQueueLesson]
    count: int


class ReviewResult(TypedDict):
    lesson_id: str
    review_status: MemoryReviewStatus
    vector_synced: bool


class _BlockCandidateLineRequired(TypedDict):
    candidate_id: str
    bundle_id: str
    tool_name: str
    layer: Literal[1, 2]
    scrubbed_evaluated_text: str
    occurrence_count: int
    first_seen_at: str
    last_seen_at: str
    normalizer_version: int
class BlockCandidateLine(_BlockCandidateLineRequired, total=False):
    """One line of a ``SqliteBlockStore`` export (fields as in the ingestion contract)."""
    schema: str
    block_fingerprint: str
    steering_directive: str | None
    statutory_anchors: list[str]
    finding: str | None
    receipt_class: Literal["production", "trial"] | None
    last_receipt_id: str | None
    receipt: MemoryReceipt
    """Layer 2 only. Verified server-side; its presence marks the row ``signed``."""
class BlockCandidateBatch(TypedDict):
    """The shape ``SqliteBlockStore.export_batches()`` yields: 1 to 25 candidate lines."""
    schema: Literal["ramen-foundry.block-candidates/1"]
    source_id: str
    candidates: list[BlockCandidateLine]
class _BlockCandidateLineResultRequired(TypedDict):
    candidate_id: str | None
    status: Literal["created", "merged", "rejected"]
class BlockCandidateLineResult(_BlockCandidateLineResultRequired, total=False):
    """Per-line outcome. A rejected line carries ``code``, ``message`` and ``issues``."""
    canonical_candidate_id: str
    occurrence_count: int
    similarity: float
    evidence: Literal["signed", "unsigned"]
    fingerprint_mismatch: bool
    code: str
    message: str
    issues: list[dict[str, str]]
class BlockCandidateSummary(TypedDict):
    created: int
    merged: int
    rejected: int
class BlockCandidateIngestResult(TypedDict):
    results: list[BlockCandidateLineResult]
    summary: BlockCandidateSummary
class RejectedBlockCandidate(BlockCandidateLineResult):
    """A rejected line from ``ingest_block_batches``, with the index of its batch."""
    batch_index: int
class BlockBatchesResult(TypedDict):
    """Totals across every batch ``ingest_block_batches`` sent."""
    batches: int
    created: int
    merged: int
    rejected: int
    rejected_lines: list[RejectedBlockCandidate]
class BlockCandidate(TypedDict):
    """A listed candidate: the export fields plus the server-side review state."""
    schema: str
    candidate_id: str
    block_fingerprint: str
    bundle_id: str
    tool_name: str
    layer: Literal[1, 2]
    scrubbed_evaluated_text: str
    steering_directive: str | None
    statutory_anchors: list[str]
    finding: str | None
    occurrence_count: int
    first_seen_at: str
    last_seen_at: str
    receipt_class: Literal["production"] | None
    evidence: Literal["signed", "unsigned"]
    last_receipt_id: str | None
    normalizer_version: int
    status: BlockCandidateStatus
    review_reason: str | None
    reviewed_at: str | None
class BlockCandidateList(TypedDict):
    candidates: list[BlockCandidate]
    count: int
    next_cursor: str | None
    """Pass as ``cursor`` for the next page; ``None`` on the last page."""
class BlockCandidateReviewResult(TypedDict):
    candidate_id: str
    status: BlockCandidateDecision
class SubTenant(TypedDict):
    sub_tenant_id: str
    created_at_ms: int
    lesson_count: int


class SubTenantList(TypedDict):
    sub_tenants: list[SubTenant]
    count: int


class EraseResult(TypedDict):
    erased: Literal[True]
    lessons_removed: int


def assert_sub_tenant_id(value: object) -> str:
    """Return *value* if it is a valid sub-tenant id, else raise ``ValueError``."""
    if not isinstance(value, str) or not _SUB_TENANT_ID.fullmatch(value):
        raise ValueError(
            "sub_tenant_id must be 1-128 characters from A-Z a-z 0-9 . _ : @ -, "
            "starting with a letter or digit"
        )
    return value


def _partition(sub_tenant_id: object) -> dict[str, str]:
    return {"X-Sub-Tenant-ID": assert_sub_tenant_id(sub_tenant_id)}


class MemoryMeshApi:
    """``client.memory``: the Enterprise Memory Mesh."""

    def __init__(self, http: httpx.Client) -> None:
        self._http = http

    def trap(self, request: TrapRequest | Mapping[str, Any], *, sub_tenant_id: str) -> TrapResult:
        """Record a verified BLOCK. Opens a 24-hour window for the matching fix."""
        return cast(
            "TrapResult",
            request_json(self._http, "POST", "/api/v1/memory/trap", json=dict(request), headers=_partition(sub_tenant_id)),
        )

    def fix(self, request: FixRequest | Mapping[str, Any], *, sub_tenant_id: str) -> FixResult:
        """Record a verified ALLOW for an open trap. Creates a lesson that awaits review."""
        return cast(
            "FixResult",
            request_json(self._http, "POST", "/api/v1/memory/fix", json=dict(request), headers=_partition(sub_tenant_id)),
        )

    def recall(self, request: RecallRequest | Mapping[str, Any], *, sub_tenant_id: str) -> RecallResult:
        """Look up an approved lesson: exact fingerprint first, then semantic."""
        return cast(
            "RecallResult",
            request_json(self._http, "POST", "/api/v1/memory/recall", json=dict(request), headers=_partition(sub_tenant_id)),
        )

    def lessons(
        self,
        *,
        sub_tenant_id: str,
        review_status: MemoryReviewStatus | None = None,
        limit: int | None = None,
        before: int | None = None,
    ) -> LessonList:
        """List lessons in the partition, optionally by review status.

        ``limit`` is 1 to 100 (default 50). ``before`` is a cursor: a positive
        integer timestamp from a previous page.
        """
        headers = _partition(sub_tenant_id)
        if limit is not None and (
            isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LESSONS_MAX_LIMIT
        ):
            raise ValueError(f"limit must be an integer from 1 to {LESSONS_MAX_LIMIT}")
        if before is not None and (isinstance(before, bool) or not isinstance(before, int) or before < 1):
            raise ValueError("before must be a positive integer")
        return cast(
            "LessonList",
            request_json(
                self._http,
                "GET",
                "/api/v1/memory/lessons",
                params={"review_status": review_status, "limit": limit, "before": before},
                headers=headers,
            ),
        )

    def review_lesson(
        self,
        lesson_id: str,
        decision: MemoryReviewDecision,
        *,
        sub_tenant_id: str,
        reason: str | None = None,
    ) -> ReviewResult:
        """Approve, reject or quarantine a lesson (admin scope)."""
        headers = _partition(sub_tenant_id)
        if not isinstance(lesson_id, str) or not _LESSON_ID.fullmatch(lesson_id):
            raise ValueError("lesson_id must be a lowercase UUID v4")
        body: dict[str, Any] = {"decision": decision}
        if reason is not None:
            body["reason"] = reason
        return cast(
            "ReviewResult",
            request_json(self._http, "PATCH", f"/api/v1/memory/lessons/{lesson_id}", json=body, headers=headers),
        )

    def ingest_block_candidates(
        self,
        batch: BlockCandidateBatch | Mapping[str, Any],
        *,
        sub_tenant_id: str,
    ) -> BlockCandidateIngestResult:
        """Upload one batch of block candidates (``{schema, source_id, candidates}``).

        Pass a batch exactly as ``SqliteBlockStore.export_batches()`` yields it.
        HTTP 200 and 201 both succeed. A line the server rejects is reported in
        ``results`` (and counted in ``summary["rejected"]``), not raised. Replaying
        a batch never double counts: counts are cumulative per ``source_id``.
        """
        headers = _partition(sub_tenant_id)
        body = _checked_batch(batch)
        return cast(
            "BlockCandidateIngestResult",
            request_json(self._http, "POST", "/api/v1/memory/block-candidates", json=body, headers=headers),
        )
    def list_block_candidates(
        self,
        *,
        sub_tenant_id: str,
        status: BlockCandidateStatus | None = None,
        layer: Literal[1, 2] | None = None,
        min_occurrences: int | None = None,
        since: datetime | str | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> BlockCandidateList:
        """List the partition's block candidates, oldest first.

        ``limit`` is 1 to 100 (default 50). ``cursor`` is the ``next_cursor`` of the
        previous page. ``since`` is an ISO 8601 string with a UTC offset, or a
        timezone-aware ``datetime``.
        """
        headers = _partition(sub_tenant_id)
        if status is not None and status not in _BLOCK_CANDIDATE_STATUSES:
            raise ValueError(f"status must be one of {', '.join(_BLOCK_CANDIDATE_STATUSES)}")
        if layer is not None and (isinstance(layer, bool) or layer not in (1, 2)):
            raise ValueError("layer must be 1 or 2")
        if min_occurrences is not None and (
            isinstance(min_occurrences, bool)
            or not isinstance(min_occurrences, int)
            or not 1 <= min_occurrences <= _MAX_OCCURRENCES
        ):
            raise ValueError(f"min_occurrences must be an integer from 1 to {_MAX_OCCURRENCES}")
        if limit is not None and (
            isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= BLOCK_CANDIDATES_MAX_LIMIT
        ):
            raise ValueError(f"limit must be an integer from 1 to {BLOCK_CANDIDATES_MAX_LIMIT}")
        if cursor is not None and (not isinstance(cursor, str) or not _CANDIDATE_CURSOR.fullmatch(cursor)):
            raise ValueError("cursor must be a next_cursor value from a previous page")
        return cast(
            "BlockCandidateList",
            request_json(
                self._http,
                "GET",
                "/api/v1/memory/block-candidates",
                params={
                    "status": status,
                    "layer": layer,
                    "min_occurrences": min_occurrences,
                    "since": _since_param(since),
                    "limit": limit,
                    "cursor": cursor,
                },
                headers=headers,
            ),
        )
    def review_block_candidate(
        self,
        candidate_id: str,
        status: BlockCandidateDecision,
        *,
        sub_tenant_id: str,
        reason: str | None = None,
    ) -> BlockCandidateReviewResult:
        """Mark a candidate ``"reviewed"`` or ``"dismissed"`` (admin scope).

        ``candidate_id`` is a lowercase UUID of any version (ramen foundry derives
        them with uuid5).
        """
        headers = _partition(sub_tenant_id)
        if not isinstance(candidate_id, str) or not _CANDIDATE_ID.fullmatch(candidate_id):
            raise ValueError("candidate_id must be a lowercase UUID")
        if status not in _BLOCK_CANDIDATE_DECISIONS:
            raise ValueError("status must be 'reviewed' or 'dismissed'")
        body: dict[str, Any] = {"status": status}
        if reason is not None:
            body["reason"] = reason
        return cast(
            "BlockCandidateReviewResult",
            request_json(
                self._http,
                "PATCH",
                f"/api/v1/memory/block-candidates/{candidate_id}",
                json=body,
                headers=headers,
            ),
        )
    def ingest_block_batches(
        self,
        batches: Iterable[BlockCandidateBatch | Mapping[str, Any]],
        *,
        sub_tenant_id: str,
    ) -> BlockBatchesResult:
        """Upload every batch of ``SqliteBlockStore.export_batches()``, one request each.

        Batches are read lazily and sent in order. Rejected lines inside a 200 or 201
        response are counted and collected in ``rejected_lines``; they do not raise.
        The first batch-level failure (for example a 409 ``CANDIDATE_LIMIT_EXCEEDED``
        or a 503) raises :class:`~ramen_ai.RamenApiError` and stops. Earlier batches
        stay ingested, and sending the same batches again is safe.
        """
        _partition(sub_tenant_id)
        if isinstance(batches, (Mapping, str, bytes)):
            raise TypeError("batches must be an iterable of batches, such as store.export_batches()")
        total: BlockBatchesResult = {"batches": 0, "created": 0, "merged": 0, "rejected": 0, "rejected_lines": []}
        for index, batch in enumerate(batches):
            outcome = self.ingest_block_candidates(batch, sub_tenant_id=sub_tenant_id)
            total["batches"] += 1
            summary = outcome["summary"]
            total["created"] += summary["created"]
            total["merged"] += summary["merged"]
            total["rejected"] += summary["rejected"]
            for line in outcome["results"]:
                if line["status"] == "rejected":
                    total["rejected_lines"].append(cast("RejectedBlockCandidate", {**line, "batch_index": index}))
        return total
    def sub_tenants(self) -> SubTenantList:
        """List the partitions that hold lessons for this tenant (admin scope)."""
        return cast("SubTenantList", request_json(self._http, "GET", "/api/v1/memory/sub-tenants"))

    def erase_sub_tenant(self, sub_tenant_id: str) -> EraseResult:
        """Permanently erase one partition: vectors first, then rows (admin scope)."""
        assert_sub_tenant_id(sub_tenant_id)
        return cast(
            "EraseResult",
            request_json(self._http, "DELETE", f"/api/v1/memory/sub-tenants/{_quote(sub_tenant_id)}"),
        )


def _checked_batch(batch: object) -> dict[str, Any]:
    """Return a copy of *batch* after the envelope checks the server would fail with 400."""
    if not isinstance(batch, Mapping):
        raise TypeError("batch must be a mapping with schema, source_id and candidates")
    body = dict(batch)
    if body.get("schema") != BLOCK_CANDIDATE_SCHEMA:
        raise ValueError(f"batch schema must be {BLOCK_CANDIDATE_SCHEMA!r}")
    source_id = body.get("source_id")
    if not isinstance(source_id, str) or not _CANDIDATE_ID.fullmatch(source_id.lower()):
        raise ValueError("batch source_id must be a UUID")
    candidates = body.get("candidates")
    if not isinstance(candidates, (list, tuple)) or not 1 <= len(candidates) <= BLOCK_CANDIDATES_MAX_PER_BATCH:
        raise ValueError(f"batch candidates must hold 1 to {BLOCK_CANDIDATES_MAX_PER_BATCH} lines")
    return body
def _since_param(since: datetime | str | None) -> str | None:
    if since is None or isinstance(since, str):
        return since
    if isinstance(since, datetime):
        if since.tzinfo is None:
            raise ValueError("since must be timezone-aware")
        return since.astimezone(timezone.utc).isoformat()
    raise ValueError("since must be an ISO 8601 string or a timezone-aware datetime")
def _quote(value: str) -> str:
    """Percent-encode a path segment like ``encodeURIComponent`` does."""
    return quote(value, safe="")


__all__ = [
    "BLOCK_CANDIDATE_SCHEMA",
    "BlockBatchesResult",
    "BlockCandidate",
    "BlockCandidateBatch",
    "BlockCandidateDecision",
    "BlockCandidateIngestResult",
    "BlockCandidateLine",
    "BlockCandidateLineResult",
    "BlockCandidateList",
    "BlockCandidateReviewResult",
    "BlockCandidateStatus",
    "BlockCandidateSummary",
    "EraseResult",
    "FixRequest",
    "FixResult",
    "LessonList",
    "MemoryMeshApi",
    "MemoryReceipt",
    "MemoryReviewDecision",
    "MemoryReviewStatus",
    "MemoryViolation",
    "RecallLesson",
    "RecallRequest",
    "RecallResult",
    "RejectedBlockCandidate",
    "ReviewQueueLesson",
    "ReviewResult",
    "SubTenant",
    "SubTenantList",
    "TrapRequest",
    "TrapResult",
    "assert_sub_tenant_id",
]
