"""Public keyless trial client (POST /api/v1/paas/try), exercised offline."""
from __future__ import annotations

import json
from collections.abc import Callable
from email.utils import format_datetime
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import pytest

import ramen_ai
from ramen_ai import (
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
    is_trial_receipt_id,
    parse_trial_quota,
    try_evaluate,
)

from .helpers import Recorder, Signer, evaluation_data

BUNDLE = "ramen__shield_core_it"
INPUT = "rm -rf / --no-preserve-root"
TRIAL_ID = "trial_b1d9c3e0-7a52-4f8c-9e21-0c4a6f7b2d18"
QUOTA_HEADERS = {
    "X-Ramen-Trial-Limit": "10",
    "X-Ramen-Trial-Remaining": "7",
    "X-Ramen-Trial-Reset": "1795564800",
}

signer = Signer()


def trial_receipt(input_text: str, verdict: int, receipt_id: str = TRIAL_ID) -> dict[str, Any]:
    return signer.receipt(
        input_text, verdict=verdict, payload={"id": receipt_id}, receipt={"id": receipt_id}
    )


def ok_body(allowed: bool, receipt: dict[str, Any] | None) -> dict[str, Any]:
    return {"success": True, "data": evaluation_data(allowed, receipt)}


def error_body(code: str, message: str, details: Any = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return {"success": False, "error": error}


def reply(body: Any, status: int = 200, headers: dict[str, str] | None = None) -> Callable[[httpx.Request], httpx.Response]:
    def handler(_request: httpx.Request) -> httpx.Response:
        if isinstance(body, str):
            return httpx.Response(status, content=body, headers=headers)
        return httpx.Response(status, json=body, headers=headers)

    return handler


def trial(handler: Callable[[httpx.Request], httpx.Response], **options: Any) -> tuple[RamenTrialClient, Recorder]:
    recorder = Recorder(handler)
    options.setdefault("public_keys", signer.keys)
    return RamenTrialClient(transport=httpx.MockTransport(recorder), **options), recorder


# --- wire format -------------------------------------------------------------


def test_posts_exactly_input_and_one_bundle_with_no_credential_headers():
    client, rec = trial(reply(ok_body(False, trial_receipt(INPUT, 0)), headers=QUOTA_HEADERS))
    client.try_evaluate(INPUT, bundle_id=BUNDLE)
    request = rec.last
    assert len(rec.requests) == 1
    assert request.method == "POST"
    assert str(request.url) == f"https://api.ramenai.dev{TRIAL_PATH}"
    assert rec.body() == {"input": INPUT, "bundle_ids": [BUNDLE]}
    transport_headers = {"host", "accept-encoding", "connection", "user-agent", "content-length"}
    assert {name.lower() for name in request.headers} - transport_headers == {"accept", "content-type"}
    assert "authorization" not in request.headers
    assert not any(name.lower().startswith("x-provider") for name in request.headers)


def test_ambient_environment_keys_are_never_sent(monkeypatch):
    monkeypatch.setenv("RAMEN_API_KEY", "ramen_ak_env_value")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-env-value")
    client, rec = trial(reply(ok_body(True, trial_receipt(INPUT, 1))))
    client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert "authorization" not in rec.last.headers
    assert b"env_value" not in rec.last.content
    assert "env_value" not in str(dict(rec.last.headers))


def test_a_trailing_slash_on_base_url_does_not_double_the_path():
    client, rec = trial(reply(ok_body(True, trial_receipt(INPUT, 1))), base_url="https://staging.example/")
    client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert str(rec.last.url) == f"https://staging.example{TRIAL_PATH}"


# --- verified verdicts --------------------------------------------------------


def test_allow_receipt_verifies_and_quota_headers_are_parsed():
    client, _ = trial(reply(ok_body(True, trial_receipt(INPUT, 1)), headers=QUOTA_HEADERS))
    verdict = client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert verdict["allowed"] is True
    assert verdict["receipt_verified"] is True
    assert verdict["data"]["receipt"]["id"] == TRIAL_ID
    assert verdict["trial"] == {"limit": 10, "remaining": 7, "reset_epoch_seconds": 1795564800}


def test_block_receipt_verifies_and_missing_headers_leave_quota_empty():
    client, _ = trial(reply(ok_body(False, trial_receipt(INPUT, 0))))
    verdict = client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert verdict["allowed"] is False
    assert verdict["receipt_verified"] is True
    assert verdict["trial"] == {}


def test_receipt_id_that_is_not_trial_uuid_fails_closed():
    client, _ = trial(reply(ok_body(True, signer.receipt(INPUT, verdict=1))))
    with pytest.raises(ReceiptVerificationError, match=r"not trial_<uuid>") as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert info.value.verdict["receipt_verified"] is False


def test_require_verified_receipt_false_returns_the_unverified_verdict():
    client, _ = trial(
        reply(ok_body(True, signer.receipt(INPUT, verdict=1))), require_verified_receipt=False
    )
    verdict = client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert verdict["receipt_verified"] is False
    assert verdict["receipt_valid"] is False
    assert "not trial_<uuid>" in (verdict["receipt_reason"] or "")


@pytest.mark.parametrize(
    "name, body",
    [
        ("different input", ok_body(True, trial_receipt("some other input", 1))),
        ("flipped verdict", ok_body(True, trial_receipt(INPUT, 0))),
        ("bad signature", ok_body(True, {**trial_receipt(INPUT, 1), "signature": "AAAA"})),
        ("unknown kid", ok_body(True, {**trial_receipt(INPUT, 1), "kid": "ramen_pk_other"})),
    ],
)
def test_tampered_receipts_are_rejected(name, body):
    client, _ = trial(reply(body))
    with pytest.raises(ReceiptVerificationError):
        client.try_evaluate(INPUT, bundle_id=BUNDLE)


def test_missing_receipt_and_receipt_alert_fail_closed():
    client, _ = trial(reply(ok_body(True, None)))
    with pytest.raises(ReceiptVerificationError, match="No Schema V5 receipt"):
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    alerted = {"success": True, "data": evaluation_data(True, None, receipt_alert="signing unavailable")}
    client, _ = trial(reply(alerted))
    with pytest.raises(ReceiptVerificationError, match="signing unavailable"):
        client.try_evaluate(INPUT, bundle_id=BUNDLE)


@pytest.mark.parametrize("body", ["not json", json.dumps({"success": True}), json.dumps([])])
def test_malformed_success_body_is_invalid_response(body):
    client, _ = trial(reply(body))
    with pytest.raises(RamenApiError) as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert info.value.code == "INVALID_RESPONSE"


# --- quota header parsing -----------------------------------------------------


def test_parse_trial_quota_keeps_only_non_negative_integers():
    assert parse_trial_quota(httpx.Headers()) == {}
    assert parse_trial_quota(httpx.Headers({"X-Ramen-Trial-Limit": "10", "X-Ramen-Trial-Remaining": "0"})) == {
        "limit": 10,
        "remaining": 0,
    }
    junk = httpx.Headers(
        {"X-Ramen-Trial-Limit": "ten", "X-Ramen-Trial-Remaining": "-1", "X-Ramen-Trial-Reset": "1.5"}
    )
    assert parse_trial_quota(junk) == {}


# --- local preflight ------------------------------------------------------------


def body_bytes(input_text: str) -> int:
    return len(
        json.dumps(
            {"input": input_text, "bundle_ids": [BUNDLE]}, separators=(",", ":"), ensure_ascii=False
        ).encode("utf-8")
    )


def test_a_2048_byte_body_is_sent_and_one_more_byte_is_refused_locally():
    exact = "a" * (TRIAL_MAX_BODY_BYTES - body_bytes(""))
    assert body_bytes(exact) == TRIAL_MAX_BODY_BYTES
    client, rec = trial(reply(ok_body(True, trial_receipt(exact, 1))))
    client.try_evaluate(exact, bundle_id=BUNDLE)
    assert len(rec.requests) == 1
    assert len(rec.last.content) == TRIAL_MAX_BODY_BYTES
    with pytest.raises(ValueError, match="bytes; the limit is 2048"):
        client.try_evaluate(exact + "a", bundle_id=BUNDLE)
    assert len(rec.requests) == 1


def test_size_limit_counts_utf8_bytes_and_the_sent_bytes_match():
    client, rec = trial(reply(ok_body(True, None)))
    with pytest.raises(ValueError, match="bytes; the limit is 2048"):
        client.try_evaluate("é" * 1100, bundle_id=BUNDLE)  # 1100 characters, 2200 bytes
    assert rec.requests == []
    text = "é" * 500
    client, rec = trial(reply(ok_body(True, trial_receipt(text, 1))))
    client.try_evaluate(text, bundle_id=BUNDLE)
    assert len(rec.last.content) == body_bytes(text)
    assert rec.body()["input"] == text


@pytest.mark.parametrize(
    "input_text, bundle_id",
    [("   ", BUNDLE), (INPUT, ""), (INPUT, [BUNDLE]), (INPUT, None), (None, BUNDLE), (b"bytes", BUNDLE)],
)
def test_invalid_arguments_never_reach_the_network(input_text, bundle_id):
    client, rec = trial(reply(ok_body(True, None)))
    with pytest.raises(ValueError):
        client.try_evaluate(input_text, bundle_id=bundle_id)
    assert rec.requests == []


# --- credential and field guards -------------------------------------------------


@pytest.mark.parametrize(
    "option",
    ["api_key", "provider_key", "provider_name", "headers", "policy_ids", "context", "attestation"],
)
def test_trial_client_has_no_credential_or_extra_field_parameters(option):
    with pytest.raises(TypeError):
        RamenTrialClient(**{option: "x"})
    with pytest.raises(TypeError):
        RamenClient.trial(**{option: "x"})
    client, _ = trial(reply(ok_body(True, None)))
    with pytest.raises(TypeError):
        client.try_evaluate(INPUT, bundle_id=BUNDLE, **{option: "x"})


def test_one_shot_try_evaluate_uses_the_same_guards_and_request():
    recorder = Recorder(reply(ok_body(True, trial_receipt(INPUT, 1))))
    verdict = try_evaluate(
        INPUT, bundle_id=BUNDLE, public_keys=signer.keys, transport=httpx.MockTransport(recorder)
    )
    assert verdict["receipt_verified"] is True
    assert recorder.body() == {"input": INPUT, "bundle_ids": [BUNDLE]}
    with pytest.raises(TypeError):
        try_evaluate(INPUT, bundle_id=BUNDLE, api_key="x")


def test_ramen_client_stays_strict_and_points_to_trial():
    for key in ("", None):
        with pytest.raises(ValueError, match=r"RamenClient\.trial\(\)"):
            RamenClient(key)  # type: ignore[arg-type]
    with pytest.raises(TypeError):
        RamenClient()  # type: ignore[call-arg]
    with RamenClient.trial() as client:
        assert isinstance(client, RamenTrialClient)


# --- server errors --------------------------------------------------------------


@pytest.mark.parametrize("scope", ["network", "asn", "global", "burst"])
def test_429_maps_each_scope_to_trial_limit_error(scope):
    details = {
        "scope": scope,
        "limit": 10,
        "reset_epoch_seconds": 1795564800,
        "signup_url": "https://ramenai.dev",
    }
    headers = {
        **QUOTA_HEADERS,
        "X-Ramen-Trial-Remaining": "0",
        "X-Ramen-Trial-Scope": scope,
        "Retry-After": "3600",
    }
    client, _ = trial(reply(error_body("TRIAL_LIMIT_EXCEEDED", "Used up", details), 429, headers))
    with pytest.raises(TrialLimitError) as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    error = info.value
    assert isinstance(error, RamenTrialError) and isinstance(error, RamenApiError)
    assert isinstance(error, httpx.HTTPStatusError)
    assert error.status == 429
    assert error.code == "TRIAL_LIMIT_EXCEEDED"
    assert error.scope == scope
    assert error.retry_after_seconds == 3600
    assert error.reset_epoch_seconds == 1795564800
    assert error.signup_url == "https://ramenai.dev"
    assert error.quota == {"limit": 10, "remaining": 0, "reset_epoch_seconds": 1795564800}


def test_429_falls_back_to_details_scope_then_unknown_and_tolerates_missing_headers():
    client, _ = trial(
        reply(error_body("TRIAL_LIMIT_EXCEEDED", "m", {"scope": "asn", "reset_epoch_seconds": 99}), 429)
    )
    with pytest.raises(TrialLimitError) as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert info.value.scope == "asn"
    assert info.value.reset_epoch_seconds == 99
    assert info.value.retry_after_seconds is None

    client, _ = trial(
        reply(error_body("TRIAL_LIMIT_EXCEEDED", "m"), 429, {"X-Ramen-Trial-Scope": "planet"})
    )
    with pytest.raises(TrialLimitError) as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert info.value.scope == "unknown"


def test_retry_after_accepts_delta_seconds_and_an_http_date_and_ignores_junk():
    in_two_minutes = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=120), usegmt=True)
    for header, check in (
        ("45", lambda n: n == 45),
        (in_two_minutes, lambda n: n is not None and 118 <= n <= 121),
        ("soon", lambda n: n is None),
    ):
        client, _ = trial(reply(error_body("TRIAL_UNAVAILABLE", "m"), 503, {"Retry-After": header}))
        with pytest.raises(RamenTrialError) as info:
            client.try_evaluate(INPUT, bundle_id=BUNDLE)
        assert not isinstance(info.value, TrialLimitError)
        assert check(info.value.retry_after_seconds), (header, info.value.retry_after_seconds)


@pytest.mark.parametrize(
    "status, code, details",
    [
        (413, "TRIAL_PAYLOAD_TOO_LARGE", {"max_bytes": 2048}),
        (403, "TRIAL_BUNDLE_NOT_ALLOWED", {"allowed_bundle_ids": [BUNDLE]}),
        (403, "TRIAL_NETWORK_UNIDENTIFIED", None),
        (400, "TRIAL_AUTHORIZATION_NOT_ACCEPTED", None),
        (400, "TRIAL_PROVIDER_KEY_NOT_ACCEPTED", None),
        (500, "TRIAL_PROXY_ERROR", None),
    ],
)
def test_other_trial_rejections_keep_status_code_details_and_quota(status, code, details):
    client, _ = trial(reply(error_body(code, f"server says {code}", details), status, QUOTA_HEADERS))
    with pytest.raises(RamenTrialError) as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    error = info.value
    assert not isinstance(error, TrialLimitError)
    assert error.status == status
    assert error.code == code
    assert error.details == details
    assert error.quota["remaining"] == 7
    assert f"server says {code}" in str(error)


def test_non_json_error_body_still_yields_a_trial_error_with_an_http_code():
    client, _ = trial(reply("<html>bad gateway</html>", 502))
    with pytest.raises(RamenTrialError) as info:
        client.try_evaluate(INPUT, bundle_id=BUNDLE)
    assert info.value.code == "HTTP_502"


def test_transport_failures_propagate_as_httpx_errors():
    def boom(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    client, _ = trial(boom)
    with pytest.raises(httpx.TransportError):
        client.try_evaluate(INPUT, bundle_id=BUNDLE)


# --- constants and helpers ---------------------------------------------------------


def test_trial_constants_match_the_deployed_contract():
    assert TRIAL_MAX_BODY_BYTES == 2048
    assert TRIAL_PATH == "/api/v1/paas/try"
    assert TRIAL_BUNDLE_IDS == PRODUCTION_BUNDLE_IDS
    assert len(TRIAL_BUNDLE_IDS) == 7
    assert ramen_ai.__version__ == "0.3.5"


def test_is_trial_receipt_id_accepts_trial_uuid_only():
    assert is_trial_receipt_id(TRIAL_ID) is True
    assert is_trial_receipt_id("b1d9c3e0-7a52-4f8c-9e21-0c4a6f7b2d18") is False
    assert is_trial_receipt_id("trial_") is False
    assert is_trial_receipt_id("trial_not-a-uuid") is False
    assert is_trial_receipt_id(None) is False
    assert is_trial_receipt_id(42) is False
