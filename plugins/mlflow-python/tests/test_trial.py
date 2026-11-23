"""Keyless trial: RamenGovernedModel with ``client=RamenClient.trial()``.

The trial transport is in-memory, so no network access or API key is needed.
"""
from __future__ import annotations

import base64
import hashlib
import json
import pickle

import httpx
import pandas as pd
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from ramen_ai import RamenClient, TrialLimitError

from ramen_mlflow import GovernanceDeniedException, RamenGovernedModel

BUNDLE = "ramen__eu_ai_act_baseline"
FRAME = pd.DataFrame([{"income": 42000, "postcode": "E1"}])


class SpyModel:
    def __init__(self) -> None:
        self.called = False

    def predict(self, model_input):
        self.called = True
        return [0.5] * len(model_input)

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


@pytest.fixture(autouse=True)
def _no_ambient_credentials(monkeypatch):
    monkeypatch.delenv("RAMEN_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)


def test_trial_allow_runs_the_model_and_sends_only_input_and_one_bundle():
    client, requests = trial_client(allowed=True)
    spy = SpyModel()
    model = RamenGovernedModel(bundle_ids=[BUNDLE], inner_model=spy, client=client, model_name="scorer")
    assert model.predict(None, FRAME) == [0.5]
    assert spy.called is True
    request = requests[0]
    assert request.url.path == "/api/v1/paas/try"
    body = json.loads(request.content)
    assert set(body) == {"input", "bundle_ids"}
    assert body["bundle_ids"] == [BUNDLE]
    assert "authorization" not in request.headers


def test_trial_block_halts_before_the_model_runs():
    client, _ = trial_client(allowed=False, steering="Postcode acts as a proxy.")
    spy = SpyModel()
    model = RamenGovernedModel(bundle_ids=[BUNDLE], inner_model=spy, client=client)
    with pytest.raises(GovernanceDeniedException) as info:
        model.predict(None, FRAME)
    assert spy.called is False
    assert info.value.receipt_verified is True


def test_trial_limit_fails_closed_and_the_model_does_not_run():
    client, _ = trial_client(reply=limit_reply)
    spy = SpyModel()
    model = RamenGovernedModel(bundle_ids=[BUNDLE], inner_model=spy, client=client)
    with pytest.raises(GovernanceDeniedException) as info:
        model.predict(None, FRAME)
    assert isinstance(info.value.__cause__, TrialLimitError)
    assert spy.called is False


def test_a_paid_client_is_rejected_because_it_would_hold_a_secret():
    paid = RamenClient("ramen_ak_test")
    with pytest.raises(TypeError, match="keyless trial client"):
        RamenGovernedModel(bundle_ids=[BUNDLE], client=paid)  # type: ignore[arg-type]
    paid.close()


@pytest.mark.parametrize(
    "kwargs",
    [
        {"bundle_ids": [BUNDLE, "ramen__shield_core_it"]},
        {"bundle_ids": [BUNDLE], "policy_ids": ["1006492f-db62-4f46-8775-48b966c5c956"]},
        {"bundle_ids": [BUNDLE], "provider_name": "openai"},
        {"bundle_ids": [BUNDLE], "fail_closed": False},
    ],
)
def test_trial_constructor_rejects_unsupported_options(kwargs):
    client, _ = trial_client()
    with pytest.raises(ValueError):
        RamenGovernedModel(client=client, **kwargs)


def test_the_trial_client_is_never_serialised_into_the_artifact():
    client, _ = trial_client()
    model = RamenGovernedModel(bundle_ids=[BUNDLE], client=client)
    blob = pickle.dumps(model)
    assert b"RamenTrialClient" not in blob
    assert model._trial_client is client
    restored = pickle.loads(blob)
    assert restored._trial_client is None
    # A reloaded model falls back to the serving environment and fails closed without a key.
    with pytest.raises(GovernanceDeniedException, match="RAMEN_API_KEY"):
        restored.predict(None, FRAME)
