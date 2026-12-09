"""Enterprise Memory Mesh client."""
from __future__ import annotations

import httpx
import pytest

from ramen_ai import RamenApiError
from ramen_ai.memory_mesh import assert_sub_tenant_id
from tests.helpers import make_client, ok

SUB = "customer-42"
LESSON_ID = "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f"
RECEIPT = {"kid": "ramen_pk_v1", "signature": "c2ln", "canonical_payload": '{"schema_version":"5.0"}'}
TRAP = {
    "domain": "fintech",
    "tool": "dispatch_wire",
    "task_description": "Dispatch a wire to a new payee account",
    "arguments": {"amount_usd": 40000},
    "evaluated_input": "dispatch_wire {...}",
    "receipt": RECEIPT,
}


def test_trap_posts_the_body_and_names_the_partition_in_the_header() -> None:
    result = {"trap": {"recorded": True, "trap_id": "t1", "opened_at": "a", "expires_at": "b", "joined": False}, "steering_directive": "Use dual control"}
    client, recorder = make_client(ok(result, 201))
    with client:
        assert client.memory.trap(TRAP, sub_tenant_id=SUB) == result
    assert recorder.last.method == "POST"
    assert str(recorder.last.url) == "https://api.ramenai.dev/api/v1/memory/trap"
    assert recorder.last.headers["X-Sub-Tenant-ID"] == SUB
    assert recorder.last.headers["Authorization"] == "Bearer ramen_ak_test"
    assert recorder.body() == TRAP
    assert "sub_tenant_id" not in recorder.body() and "tenant_id" not in recorder.body()


def test_fix_and_recall_use_their_routes_and_the_partition_header() -> None:
    client, recorder = make_client(ok({}))
    with client:
        client.memory.fix({"trap_id": "t1", "arguments": {}, "evaluated_input": "x", "receipt": RECEIPT}, sub_tenant_id=SUB)
        client.memory.recall(
            {"domain": "fintech", "tool": "dispatch_wire", "task_description": "Dispatch a wire to a new payee", "arguments": {}, "include_pending": True},
            sub_tenant_id=SUB,
        )
    assert [r.url.path for r in recorder.requests] == ["/api/v1/memory/fix", "/api/v1/memory/recall"]
    assert all(r.headers["X-Sub-Tenant-ID"] == SUB for r in recorder.requests)
    assert recorder.body()["include_pending"] is True


@pytest.mark.parametrize("bad", ["", "__reserved", "has space", "a" * 129, "ok\nX-Evil: 1", None, 7])
def test_every_lesson_call_refuses_a_malformed_sub_tenant_before_any_request(bad: object) -> None:
    client, recorder = make_client(ok({}))
    with client:
        with pytest.raises(ValueError):
            client.memory.trap(TRAP, sub_tenant_id=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            client.memory.recall(TRAP, sub_tenant_id=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            client.memory.lessons(sub_tenant_id=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            client.memory.review_lesson(LESSON_ID, "approve", sub_tenant_id=bad)  # type: ignore[arg-type]
    assert recorder.requests == []


@pytest.mark.parametrize("good", ["a", "customer-42", "org:team@example.com", "A.b_c-d", "9" * 128])
def test_assert_sub_tenant_id_accepts_the_documented_alphabet(good: str) -> None:
    assert assert_sub_tenant_id(good) == good


def test_lessons_sends_review_status_limit_and_before_as_a_query_string() -> None:
    client, recorder = make_client(ok({"lessons": [], "count": 0}))
    with client:
        client.memory.lessons(sub_tenant_id=SUB, review_status="pending_review", limit=20, before=1760000000000)
    assert recorder.last.method == "GET"
    assert dict(recorder.last.url.params) == {"review_status": "pending_review", "limit": "20", "before": "1760000000000"}
    assert recorder.last.headers["X-Sub-Tenant-ID"] == SUB


@pytest.mark.parametrize("kwargs", [{"limit": 0}, {"limit": 101}, {"limit": True}, {"before": 0}, {"before": -5}])
def test_lessons_validates_paging_before_any_request(kwargs: dict) -> None:
    client, recorder = make_client(ok({}))
    with client, pytest.raises(ValueError):
        client.memory.lessons(sub_tenant_id=SUB, **kwargs)
    assert recorder.requests == []


def test_review_lesson_patches_the_lesson_with_the_decision_and_optional_reason() -> None:
    client, recorder = make_client(ok({"lesson_id": LESSON_ID, "review_status": "approved", "vector_synced": True}))
    with client:
        client.memory.review_lesson(LESSON_ID, "approve", sub_tenant_id=SUB)
        client.memory.review_lesson(LESSON_ID, "quarantine", sub_tenant_id=SUB, reason="needs a second look")
    assert recorder.requests[0].method == "PATCH"
    assert recorder.requests[0].url.path == f"/api/v1/memory/lessons/{LESSON_ID}"
    assert recorder.body(0) == {"decision": "approve"}
    assert recorder.body(1) == {"decision": "quarantine", "reason": "needs a second look"}


@pytest.mark.parametrize("bad", ["../sub-tenants", "not-a-uuid", f"{LESSON_ID}/x", LESSON_ID.upper()])
def test_review_lesson_rejects_an_id_that_could_escape_the_path(bad: str) -> None:
    client, recorder = make_client(ok({}))
    with client, pytest.raises(ValueError):
        client.memory.review_lesson(bad, "approve", sub_tenant_id=SUB)
    assert recorder.requests == []


def test_sub_tenants_lists_without_a_partition_header() -> None:
    data = {"sub_tenants": [{"sub_tenant_id": SUB, "created_at_ms": 1, "lesson_count": 3}], "count": 1}
    client, recorder = make_client(ok(data))
    with client:
        assert client.memory.sub_tenants() == data
    assert recorder.last.url.path == "/api/v1/memory/sub-tenants"
    assert "X-Sub-Tenant-ID" not in recorder.last.headers


def test_erase_sub_tenant_deletes_the_encoded_partition_and_validates_the_id() -> None:
    client, recorder = make_client(ok({"erased": True, "lessons_removed": 3}))
    with client:
        assert client.memory.erase_sub_tenant("org:team@example.com") == {"erased": True, "lessons_removed": 3}
        with pytest.raises(ValueError):
            client.memory.erase_sub_tenant("../lessons")
    assert recorder.last.method == "DELETE"
    assert recorder.last.url.raw_path == b"/api/v1/memory/sub-tenants/org%3Ateam%40example.com"
    assert len(recorder.requests) == 1


def test_mesh_errors_surface_the_server_code_status_and_details() -> None:
    body = {"success": False, "error": {"code": "TIER_REQUIRED", "message": "Memory Mesh needs the enterprise tier", "details": {"required": "enterprise"}}}
    client, _ = make_client(lambda _r: httpx.Response(403, json=body))
    with client, pytest.raises(RamenApiError) as raised:
        client.memory.recall(TRAP, sub_tenant_id=SUB)
    assert raised.value.status == 403
    assert raised.value.code == "TIER_REQUIRED"
    assert raised.value.details == {"required": "enterprise"}


def test_a_recall_that_finds_nothing_returns_match_false() -> None:
    client, _ = make_client(ok({"match": False}))
    with client:
        assert client.memory.recall(TRAP, sub_tenant_id=SUB) == {"match": False}
# -- block candidates -----------------------------------------------------------------------
SOURCE_ID = "0b0c8f0e-5d47-4c52-9a4e-6f2d1f0f3a11"
UUID5_ID = "39b5abb8-7a62-58bf-b2f9-502e1ac3fbdf"  # a uuid5, as ramen foundry derives candidate ids
SECOND_ID = "7c1d2e3f-4a5b-5c6d-8e7f-0a1b2c3d4e5f"
SCHEMA = "ramen-foundry.block-candidates/1"
def candidate(candidate_id: str = UUID5_ID, **extra: object) -> dict:
    return {
        "schema": SCHEMA,
        "candidate_id": candidate_id,
        "block_fingerprint": "a" * 64,
        "bundle_id": "warehouse-amr-safety",
        "tool_name": "move_robot",
        "layer": 2,
        "scrubbed_evaluated_text": "move_robot {speed: 3.5}",
        "steering_directive": "Reduce speed near pedestrians",
        "statutory_anchors": ["ISO 3691-4"],
        "finding": "speed-limit",
        "occurrence_count": 2,
        "first_seen_at": "2026-12-01T10:00:00Z",
        "last_seen_at": "2026-12-08T10:00:00Z",
        "normalizer_version": 1,
        "receipt_class": None,
        "last_receipt_id": None,
        **extra,
    }
def batch(*ids: str) -> dict:
    return {"schema": SCHEMA, "source_id": SOURCE_ID, "candidates": [candidate(i) for i in (ids or (UUID5_ID,))]}
def ingest_data(created: int = 0, merged: int = 0, rejected: int = 0, results: list | None = None) -> dict:
    return {"results": results or [], "summary": {"created": created, "merged": merged, "rejected": rejected}}
@pytest.mark.parametrize("status", [200, 201])
def test_ingest_block_candidates_posts_the_batch_unchanged_and_accepts_200_and_201(status: int) -> None:
    data = ingest_data(
        created=1,
        results=[{"candidate_id": UUID5_ID, "status": "created", "canonical_candidate_id": UUID5_ID, "occurrence_count": 2}],
    )
    sent = batch()
    client, recorder = make_client(ok(data, status))
    with client:
        assert client.memory.ingest_block_candidates(sent, sub_tenant_id=SUB) == data
    assert recorder.last.method == "POST"
    assert str(recorder.last.url) == "https://api.ramenai.dev/api/v1/memory/block-candidates"
    assert recorder.last.headers["X-Sub-Tenant-ID"] == SUB
    assert recorder.body() == sent
    assert "sub_tenant_id" not in recorder.body() and "tenant_id" not in recorder.body()
def test_ingest_block_candidates_returns_rejected_lines_instead_of_raising() -> None:
    rejected = {
        "candidate_id": SECOND_ID,
        "status": "rejected",
        "code": "CREDENTIAL_REJECTED",
        "message": "Residual credential",
        "issues": [{"path": "scrubbed_evaluated_text", "message": "matches a credential shape"}],
    }
    data = ingest_data(created=1, merged=0, rejected=1, results=[{"candidate_id": UUID5_ID, "status": "created"}, rejected])
    client, _ = make_client(ok(data, 201))
    with client:
        result = client.memory.ingest_block_candidates(batch(UUID5_ID, SECOND_ID), sub_tenant_id=SUB)
    assert result["summary"] == {"created": 1, "merged": 0, "rejected": 1}
    assert result["results"][1] == rejected
def test_ingest_block_candidates_does_not_mutate_the_caller_batch() -> None:
    sent = batch()
    before = repr(sent)
    client, _ = make_client(ok(ingest_data(merged=1), 200))
    with client:
        client.memory.ingest_block_candidates(sent, sub_tenant_id=SUB)
    assert repr(sent) == before
def test_a_batch_level_409_raises_with_the_server_code() -> None:
    body = {"success": False, "error": {"code": "CANDIDATE_LIMIT_EXCEEDED", "message": "Sub-tenant candidate limit reached"}}
    client, _ = make_client(lambda _r: httpx.Response(409, json=body))
    with client, pytest.raises(RamenApiError) as raised:
        client.memory.ingest_block_candidates(batch(), sub_tenant_id=SUB)
    assert raised.value.status == 409
    assert raised.value.code == "CANDIDATE_LIMIT_EXCEEDED"
@pytest.mark.parametrize(
    "bad",
    [
        {**batch(), "schema": "other/1"},
        {**batch(), "source_id": "not-a-uuid"},
        {**batch(), "candidates": []},
        {**batch(), "candidates": [candidate()] * 26},
        {"schema": SCHEMA, "source_id": SOURCE_ID},
    ],
)
def test_ingest_block_candidates_refuses_a_bad_envelope_before_any_request(bad: dict) -> None:
    client, recorder = make_client(ok(ingest_data()))
    with client, pytest.raises(ValueError):
        client.memory.ingest_block_candidates(bad, sub_tenant_id=SUB)
    assert recorder.requests == []
def test_ingest_block_candidates_accepts_the_largest_batch_and_rejects_a_non_mapping() -> None:
    client, recorder = make_client(ok(ingest_data(created=25), 201))
    with client:
        client.memory.ingest_block_candidates({**batch(), "candidates": [candidate()] * 25}, sub_tenant_id=SUB)
        with pytest.raises(TypeError):
            client.memory.ingest_block_candidates([batch()], sub_tenant_id=SUB)  # type: ignore[arg-type]
    assert len(recorder.requests) == 1
@pytest.mark.parametrize("bad", ["", "__reserved", "has space", "ok\nX-Evil: 1", None])
def test_every_block_candidate_call_requires_a_valid_sub_tenant_before_any_request(bad: object) -> None:
    client, recorder = make_client(ok({}))
    with client:
        with pytest.raises(ValueError):
            client.memory.ingest_block_candidates(batch(), sub_tenant_id=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            client.memory.list_block_candidates(sub_tenant_id=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            client.memory.review_block_candidate(UUID5_ID, "reviewed", sub_tenant_id=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            client.memory.ingest_block_batches([batch()], sub_tenant_id=bad)  # type: ignore[arg-type]
    assert recorder.requests == []
def test_list_block_candidates_sends_every_filter_as_a_query_string() -> None:
    data = {"candidates": [], "count": 0, "next_cursor": None}
    client, recorder = make_client(ok(data))
    with client:
        assert (
            client.memory.list_block_candidates(
                sub_tenant_id=SUB,
                status="new",
                layer=2,
                min_occurrences=3,
                since="2026-12-01T00:00:00Z",
                limit=25,
            )
            == data
        )
    assert recorder.last.method == "GET"
    assert recorder.last.url.path == "/api/v1/memory/block-candidates"
    assert dict(recorder.last.url.params) == {
        "status": "new",
        "layer": "2",
        "min_occurrences": "3",
        "since": "2026-12-01T00:00:00Z",
        "limit": "25",
    }
    assert recorder.last.headers["X-Sub-Tenant-ID"] == SUB
def test_list_block_candidates_sends_no_query_when_no_filter_is_given() -> None:
    client, recorder = make_client(ok({"candidates": [], "count": 0, "next_cursor": None}))
    with client:
        client.memory.list_block_candidates(sub_tenant_id=SUB)
    assert dict(recorder.last.url.params) == {}
def test_list_block_candidates_follows_the_cursor_to_the_last_page() -> None:
    cursor = f"1765000000000:{UUID5_ID}"
    pages = iter(
        [
            {"candidates": [candidate()], "count": 1, "next_cursor": cursor},
            {"candidates": [candidate(SECOND_ID)], "count": 1, "next_cursor": None},
        ]
    )
    client, recorder = make_client(lambda _r: httpx.Response(200, json={"success": True, "data": next(pages)}))
    with client:
        first = client.memory.list_block_candidates(sub_tenant_id=SUB, limit=1)
        second = client.memory.list_block_candidates(sub_tenant_id=SUB, limit=1, cursor=first["next_cursor"])
    assert "cursor" not in recorder.requests[0].url.params
    assert recorder.requests[1].url.params["cursor"] == cursor
    assert second["next_cursor"] is None
def test_list_block_candidates_encodes_an_aware_datetime_as_utc_iso() -> None:
    from datetime import datetime, timedelta, timezone
    client, recorder = make_client(ok({"candidates": [], "count": 0, "next_cursor": None}))
    with client:
        client.memory.list_block_candidates(
            sub_tenant_id=SUB, since=datetime(2026, 12, 1, 12, 0, tzinfo=timezone(timedelta(hours=2)))
        )
    assert recorder.last.url.params["since"] == "2026-12-01T10:00:00+00:00"
@pytest.mark.parametrize(
    "kwargs",
    [
        {"limit": 0},
        {"limit": 101},
        {"limit": True},
        {"layer": 3},
        {"layer": True},
        {"min_occurrences": 0},
        {"status": "promotedd"},
        {"cursor": "nope"},
        {"cursor": f"1:{UUID5_ID.upper()}"},
        {"since": 12345},
    ],
)
def test_list_block_candidates_validates_filters_before_any_request(kwargs: dict) -> None:
    client, recorder = make_client(ok({}))
    with client, pytest.raises(ValueError):
        client.memory.list_block_candidates(sub_tenant_id=SUB, **kwargs)
    assert recorder.requests == []
def test_list_block_candidates_rejects_a_naive_datetime() -> None:
    from datetime import datetime
    client, recorder = make_client(ok({}))
    with client, pytest.raises(ValueError):
        client.memory.list_block_candidates(sub_tenant_id=SUB, since=datetime(2026, 12, 1))
    assert recorder.requests == []
@pytest.mark.parametrize("candidate_id", [UUID5_ID, LESSON_ID, "00000000-0000-1000-8000-000000000000"])
def test_review_block_candidate_patches_any_uuid_version_with_status_and_optional_reason(candidate_id: str) -> None:
    client, recorder = make_client(ok({"candidate_id": candidate_id, "status": "reviewed"}))
    with client:
        client.memory.review_block_candidate(candidate_id, "reviewed", sub_tenant_id=SUB)
        client.memory.review_block_candidate(candidate_id, "dismissed", sub_tenant_id=SUB, reason="duplicate of a known block")
    assert recorder.requests[0].method == "PATCH"
    assert recorder.requests[0].url.path == f"/api/v1/memory/block-candidates/{candidate_id}"
    assert recorder.requests[0].headers["X-Sub-Tenant-ID"] == SUB
    assert recorder.body(0) == {"status": "reviewed"}
    assert recorder.body(1) == {"status": "dismissed", "reason": "duplicate of a known block"}
@pytest.mark.parametrize("bad", ["../lessons", "not-a-uuid", f"{UUID5_ID}/x", UUID5_ID.upper(), "", None])
def test_review_block_candidate_rejects_an_id_that_could_escape_the_path(bad: object) -> None:
    client, recorder = make_client(ok({}))
    with client, pytest.raises(ValueError):
        client.memory.review_block_candidate(bad, "reviewed", sub_tenant_id=SUB)  # type: ignore[arg-type]
    assert recorder.requests == []
@pytest.mark.parametrize("status", ["promoted", "new", "approve", ""])
def test_review_block_candidate_only_allows_reviewed_or_dismissed(status: str) -> None:
    client, recorder = make_client(ok({}))
    with client, pytest.raises(ValueError):
        client.memory.review_block_candidate(UUID5_ID, status, sub_tenant_id=SUB)  # type: ignore[arg-type]
    assert recorder.requests == []
def test_ingest_block_batches_aggregates_counts_and_collects_rejected_lines() -> None:
    rejected = {"candidate_id": SECOND_ID, "status": "rejected", "code": "CANDIDATE_TOO_OLD", "message": "Too old"}
    answers = iter(
        [
            (201, ingest_data(created=2, merged=1, results=[{"candidate_id": UUID5_ID, "status": "created"}])),
            (200, ingest_data(merged=1, rejected=1, results=[{"candidate_id": UUID5_ID, "status": "merged"}, rejected])),
        ]
    )
    def respond(_request: httpx.Request) -> httpx.Response:
        status, data = next(answers)
        return httpx.Response(status, json={"success": True, "data": data})
    exported = (b for b in [batch(UUID5_ID), batch(UUID5_ID, SECOND_ID)])  # a lazy export_batches() stand-in
    client, recorder = make_client(respond)
    with client:
        result = client.memory.ingest_block_batches(exported, sub_tenant_id=SUB)
    assert result == {
        "batches": 2,
        "created": 2,
        "merged": 2,
        "rejected": 1,
        "rejected_lines": [{**rejected, "batch_index": 1}],
    }
    assert [r.url.path for r in recorder.requests] == ["/api/v1/memory/block-candidates"] * 2
    assert all(r.headers["X-Sub-Tenant-ID"] == SUB for r in recorder.requests)
    assert recorder.body(0) == batch(UUID5_ID) and recorder.body(1) == batch(UUID5_ID, SECOND_ID)
@pytest.mark.parametrize("failure", [(409, "CANDIDATE_LIMIT_EXCEEDED"), (503, "SERVICE_UNAVAILABLE")])
def test_ingest_block_batches_stops_at_the_first_failed_batch(failure: tuple[int, str]) -> None:
    status, code = failure
    calls = 0
    def respond(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 2:
            return httpx.Response(status, json={"success": False, "error": {"code": code, "message": "stop"}})
        return httpx.Response(201, json={"success": True, "data": ingest_data(created=1)})
    consumed: list[int] = []
    def export() -> object:
        for index in range(4):
            consumed.append(index)
            yield batch(UUID5_ID)
    client, recorder = make_client(respond)
    with client, pytest.raises(RamenApiError) as raised:
        client.memory.ingest_block_batches(export(), sub_tenant_id=SUB)  # type: ignore[arg-type]
    assert raised.value.status == status
    assert raised.value.code == code
    assert len(recorder.requests) == 2
    assert consumed == [0, 1]  # the export is read lazily and stops at the failure
def test_ingest_block_batches_with_an_empty_export_sends_nothing() -> None:
    client, recorder = make_client(ok({}))
    with client:
        result = client.memory.ingest_block_batches(iter(()), sub_tenant_id=SUB)
    assert result == {"batches": 0, "created": 0, "merged": 0, "rejected": 0, "rejected_lines": []}
    assert recorder.requests == []
@pytest.mark.parametrize("bad", [batch(), "batches", b"batches"])
def test_ingest_block_batches_asks_for_an_iterable_of_batches(bad: object) -> None:
    client, recorder = make_client(ok({}))
    with client, pytest.raises(TypeError):
        client.memory.ingest_block_batches(bad, sub_tenant_id=SUB)  # type: ignore[arg-type]
    assert recorder.requests == []
