"""Keyless trial: RamenSafetyCallbackHandler with ``client=RamenClient.trial()``.

The trial transport is in-memory, so no network access or API key is needed.
"""
from __future__ import annotations

import base64
import hashlib
import json
from uuid import uuid4

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from ramen_ai import RamenClient, TrialLimitError

from ramen_langchain import RamenSafetyCallbackHandler, RamenSafetyException

BUNDLE = "ramen__shield_core_it"
SERIALIZED = {"name": "drop_table", "description": "Drops a table"}

# --------------------------------------------------------------------------- #
# Keyless trial fixtures: a throwaway signer and an offline trial transport.    #
# --------------------------------------------------------------------------- #
TRIAL_ID = "trial_b1d9c3e0-7a52-4f8c-9e21-0c4a6f7b2d18"
TRIAL_POLICY_ID = "1006492f-db62-4f46-8775-48b966c5c956"
TRIAL_EXECUTED_AT = "2026-11-23T10:00:00.000Z"
QUOTA_HEADERS = {
    "X-Ramen-Trial-Limit": "10",
    "X-Ramen-Trial-Remaining": "9",
    "X-Ramen-Trial-Reset": "1795564800",
}
_SIGNER = Ed25519PrivateKey.generate()
TRIAL_KEYS = {
    "ramen_pk_v1": base64.b64encode(
        _SIGNER.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    ).decode("ascii")
}


def signed_trial_body(input_text: str, *, allowed: bool, steering: str | None = None) -> dict:
    signed = {
        "schema_version": "5.0",
        "kid": "ramen_pk_v1",
        "id": TRIAL_ID,
        "timestamp": TRIAL_EXECUTED_AT,
        "policy_ids": [TRIAL_POLICY_ID],
        "payload_hash": hashlib.sha256(input_text.encode("utf-8")).hexdigest(),
        "verdict": 1 if allowed else 0,
        "reasoning": "",
        "steering": steering or "",
        "statutory_anchors": [],
    }
    canonical = json.dumps(signed, separators=(",", ":"))
    signature = base64.urlsafe_b64encode(_SIGNER.sign(canonical.encode("utf-8"))).rstrip(b"=")
    return {
        "success": True,
        "data": {
            "allowed": allowed,
            "policy_ids": [TRIAL_POLICY_ID],
            "policies_evaluated": 1,
            "policies_passed": 1 if allowed else 0,
            "policies_failed": 0 if allowed else 1,
            "policies_errored": 0,
            "total_violations": [],
            "results": [{"instruction": steering}] if steering else [],
            "execution_time_ms": 3,
            "executed_at": TRIAL_EXECUTED_AT,
            "statutory_anchors": [],
            "receipt": {
                "id": TRIAL_ID,
                "schema_version": "5.0",
                "kid": "ramen_pk_v1",
                "signature": signature.decode("ascii"),
                "canonical_payload": canonical,
            },
        },
    }


def trial_client(*, allowed: bool = True, steering: str | None = None, reply=None):
    """A trial client on an in-memory transport, plus the list of requests it received."""
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if reply is not None:
            return reply(request)
        sent = json.loads(request.content)["input"]
        return httpx.Response(
            200, json=signed_trial_body(sent, allowed=allowed, steering=steering), headers=QUOTA_HEADERS
        )

    client = RamenClient.trial(public_keys=TRIAL_KEYS, transport=httpx.MockTransport(respond))
    return client, requests


def limit_reply(_request: httpx.Request) -> httpx.Response:
    return httpx.Response(
        429,
        json={
            "success": False,
            "error": {
                "code": "TRIAL_LIMIT_EXCEEDED",
                "message": "used up",
                "details": {"scope": "network", "reset_epoch_seconds": 1795564800},
            },
        },
        headers={**QUOTA_HEADERS, "X-Ramen-Trial-Remaining": "0", "X-Ramen-Trial-Scope": "network", "Retry-After": "3600"},
    )


def _fire(handler: RamenSafetyCallbackHandler, input_str: str = "users_prod") -> None:
    handler.on_tool_start(SERIALIZED, input_str, run_id=uuid4())


def test_trial_allow_sends_only_input_and_one_bundle_without_credentials():
    client, requests = trial_client(allowed=True)
    handler = RamenSafetyCallbackHandler(client=client, bundle_ids=[BUNDLE], context={"team": "x"})
    _fire(handler)
    assert len(requests) == 1
    request = requests[0]
    assert request.url.path == "/api/v1/paas/try"
    body = json.loads(request.content)
    assert set(body) == {"input", "bundle_ids"}
    assert body["bundle_ids"] == [BUNDLE]
    assert json.loads(body["input"])["tool"] == "drop_table"
    assert "authorization" not in request.headers
    assert not any(name.lower().startswith("x-provider") for name in request.headers)


def test_trial_block_raises_with_verified_receipt():
    client, _ = trial_client(allowed=False, steering="Do not drop production tables.")
    handler = RamenSafetyCallbackHandler(client=client, bundle_ids=[BUNDLE])
    with pytest.raises(RamenSafetyException) as info:
        _fire(handler)
    assert info.value.receipt_verified is True
    assert "production tables" in (info.value.steering or "")


def test_trial_limit_fails_closed_and_keeps_the_typed_cause():
    client, _ = trial_client(reply=limit_reply)
    handler = RamenSafetyCallbackHandler(client=client, bundle_ids=[BUNDLE])
    with pytest.raises(RamenSafetyException) as info:
        _fire(handler)
    assert isinstance(info.value.__cause__, TrialLimitError)
    assert info.value.__cause__.scope == "network"
    assert info.value.receipt_verified is False


def test_oversized_trial_payload_is_blocked_without_a_request():
    client, requests = trial_client()
    handler = RamenSafetyCallbackHandler(client=client, bundle_ids=[BUNDLE])
    with pytest.raises(RamenSafetyException) as info:
        _fire(handler, "x" * 3000)
    assert isinstance(info.value.__cause__, ValueError)
    assert requests == []


@pytest.mark.parametrize(
    "kwargs",
    [
        {"bundle_ids": [BUNDLE, "ramen__eu_ai_act_baseline"]},
        {"bundle_ids": [BUNDLE], "policy_ids": ["1006492f-db62-4f46-8775-48b966c5c956"]},
        {"bundle_ids": [BUNDLE], "provider_key": "sk-x"},
        {"bundle_ids": [BUNDLE], "provider_name": "openai"},
        {"policy_ids": ["1006492f-db62-4f46-8775-48b966c5c956"]},
    ],
)
def test_trial_constructor_rejects_unsupported_scope(kwargs):
    client, _ = trial_client()
    with pytest.raises(ValueError):
        RamenSafetyCallbackHandler(client=client, **kwargs)


def test_api_key_and_client_are_mutually_exclusive_and_one_is_required():
    client, _ = trial_client()
    with pytest.raises(ValueError, match="not both"):
        RamenSafetyCallbackHandler(api_key="ramen_ak_x", client=client, bundle_ids=[BUNDLE])
    with pytest.raises(ValueError, match=r"RamenClient\.trial\(\)"):
        RamenSafetyCallbackHandler(bundle_ids=[BUNDLE])


def test_close_leaves_an_injected_client_open_and_closes_an_owned_one():
    client, _ = trial_client()
    injected = RamenSafetyCallbackHandler(client=client, bundle_ids=[BUNDLE])
    injected.close()
    assert client._http.is_closed is False
    owned = RamenSafetyCallbackHandler(api_key="ramen_ak_x", bundle_ids=[BUNDLE])
    owned.close()
    assert owned._client._http.is_closed is True
    client.close()


def test_an_injected_paid_client_uses_the_authenticated_path():
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"success": True, "data": {"allowed": True, "policy_ids": []}})

    paid = RamenClient("ramen_ak_test", transport=httpx.MockTransport(respond))
    handler = RamenSafetyCallbackHandler(
        client=paid, bundle_ids=[BUNDLE], require_receipt_verified=False, context={"team": "x"}
    )
    _fire(handler)
    assert seen[0].url.path == "/api/v1/paas/evaluate"
    assert seen[0].headers["authorization"] == "Bearer ramen_ak_test"
    assert json.loads(seen[0].content)["context"]["team"] == "x"
    paid.close()
