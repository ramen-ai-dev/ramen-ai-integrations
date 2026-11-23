"""
ramen_ai.trial — the public keyless trial (``POST /api/v1/paas/try``).

The trial is an explicit opt-in. :class:`RamenTrialClient` has no API key
parameter, sends only ``Content-Type`` and ``Accept``, and never reads the
environment, so it cannot send credentials and a misconfigured paid key can
never end up here. Every success is verified locally against the pinned
Schema V5 key and must carry a ``trial_<uuid>`` receipt.

Usage
-----
    from ramen_ai import RamenClient

    with RamenClient.trial() as client:
        verdict = client.try_evaluate(
            "rm -rf / --no-preserve-root",
            bundle_id="ramen__shield_core_it",
        )
    print(verdict["allowed"], verdict["trial"]["remaining"])
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from ._http import _invalid, error_from_response
from ._verdict import build_verdict
from .constants import TRIAL_MAX_BODY_BYTES, TRIAL_PATH
from .errors import RamenTrialError, ReceiptVerificationError, TrialLimitError
from .types import TrialQuota, TrialVerdict
from .verifier import AUDIT_PUBLIC_KEYS, is_trial_receipt_id

_DEFAULT_BASE_URL = "https://api.ramenai.dev"
_DEFAULT_TIMEOUT = 30.0
_KNOWN_SCOPES = ("network", "asn", "global", "burst")
_DIGITS = re.compile(r"[0-9]+")


def _non_negative_int(value: str | None) -> int | None:
    if value is None:
        return None
    text = value.strip()
    return int(text) if _DIGITS.fullmatch(text) else None


def parse_trial_quota(headers: Mapping[str, str]) -> TrialQuota:
    """Read the ``X-Ramen-Trial-*`` headers. Never raises; unusable values are left out."""
    quota: TrialQuota = {}
    limit = _non_negative_int(headers.get("X-Ramen-Trial-Limit"))
    remaining = _non_negative_int(headers.get("X-Ramen-Trial-Remaining"))
    reset = _non_negative_int(headers.get("X-Ramen-Trial-Reset"))
    if limit is not None:
        quota["limit"] = limit
    if remaining is not None:
        quota["remaining"] = remaining
    if reset is not None:
        quota["reset_epoch_seconds"] = reset
    return quota


def _parse_retry_after(value: str | None) -> int | None:
    if value is None:
        return None
    text = value.strip()
    if _DIGITS.fullmatch(text):
        return int(text)
    try:
        when = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    seconds = (when - datetime.now(timezone.utc)).total_seconds()
    return max(0, int(seconds) + (1 if seconds % 1 else 0))


def _trial_error(response: httpx.Response) -> RamenTrialError:
    base = error_from_response(response, prefix="try failed")
    quota = parse_trial_quota(response.headers)
    retry_after = _parse_retry_after(response.headers.get("Retry-After"))
    common: dict[str, Any] = {
        "request": response.request,
        "response": response,
        "code": base.code,
        "details": base.details,
        "quota": quota,
        "retry_after_seconds": retry_after,
    }
    message = str(base)
    if response.status_code != 429:
        return RamenTrialError(message, **common)
    details = base.details if isinstance(base.details, dict) else {}
    header_scope = (response.headers.get("X-Ramen-Trial-Scope") or "").strip().lower()
    detail_scope = str(details.get("scope", "")).lower()
    scope = next((s for s in (header_scope, detail_scope) if s in _KNOWN_SCOPES), "unknown")
    reset = quota.get("reset_epoch_seconds")
    detail_reset = details.get("reset_epoch_seconds")
    if reset is None and isinstance(detail_reset, int) and not isinstance(detail_reset, bool):
        reset = detail_reset
    signup_url = details.get("signup_url")
    return TrialLimitError(
        message,
        **common,
        scope=scope,
        reset_epoch_seconds=reset,
        signup_url=signup_url if isinstance(signup_url, str) else None,
    )


class RamenTrialClient:
    """
    Synchronous client for the public keyless trial.

    Parameters
    ----------
    base_url:
        Override the API base URL (staging or tests).
    timeout:
        HTTP request timeout in seconds (default: 30).
    require_verified_receipt:
        Fail closed. When true (the default), :meth:`try_evaluate` raises
        :class:`ramen_ai.ReceiptVerificationError` unless the response carries
        a ``trial_<uuid>`` receipt that verifies against the response.
    public_keys:
        Override the pinned receipt keys (for example with test vectors).
    transport:
        A custom ``httpx`` transport, for proxies or tests.
    """

    def __init__(
        self,
        *,
        base_url: str = _DEFAULT_BASE_URL,
        timeout: float = _DEFAULT_TIMEOUT,
        require_verified_receipt: bool = True,
        public_keys: Mapping[str, str] | None = None,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._require_verified_receipt = require_verified_receipt
        self._public_keys: Mapping[str, str] = AUDIT_PUBLIC_KEYS if public_keys is None else public_keys
        # No Authorization and no provider headers: only these two are ever sent.
        self._http = httpx.Client(
            base_url=base_url,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            timeout=timeout,
            transport=transport,
        )

    def try_evaluate(self, input_text: str, *, bundle_id: str) -> TrialVerdict:
        """
        Evaluate *input_text* against one public trial bundle.

        Returns a verified verdict plus ``trial``, the caller's remaining daily
        allowance. Fail-closed: any raised exception means the input was not
        approved. There is no retry and no fallback to an authenticated
        evaluation.

        Raises
        ------
        ValueError
            Before any request, if *input_text* or *bundle_id* is empty or not a
            string, or the request body exceeds 2,048 UTF-8 bytes.
        ramen_ai.TrialLimitError
            HTTP 429. ``scope`` is ``network``, ``asn``, ``global`` or ``burst``.
        ramen_ai.RamenTrialError
            Any other non-success response. It subclasses ``RamenApiError``.
        ramen_ai.ReceiptVerificationError
            If ``require_verified_receipt`` is set and the receipt does not verify.
        httpx.TransportError
            Timeouts, DNS and connection failures propagate unwrapped.
        """
        if not isinstance(input_text, str) or not input_text.strip():
            raise ValueError("input_text must be a non-empty string.")
        if not isinstance(bundle_id, str) or not bundle_id.strip():
            raise ValueError(
                "bundle_id must be a single non-empty string; the trial evaluates one bundle per request."
            )
        # Serialize once and send these exact bytes, so the size checked here is the size sent.
        body = json.dumps(
            {"input": input_text, "bundle_ids": [bundle_id]},
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")
        if len(body) > TRIAL_MAX_BODY_BYTES:
            raise ValueError(
                f"trial request body is {len(body)} bytes; the limit is {TRIAL_MAX_BODY_BYTES}. "
                "Shorten the input or use an API key."
            )

        response = self._http.post(TRIAL_PATH, content=body)
        if not response.is_success:
            raise _trial_error(response)
        try:
            envelope: Any = response.json()
        except ValueError as error:
            raise _invalid(response, "try response was not valid JSON") from error
        data = envelope.get("data") if isinstance(envelope, dict) else None
        if not isinstance(data, dict):
            raise _invalid(response, "try response missing data envelope")

        verdict: TrialVerdict = build_verdict(data, input_text, self._public_keys)  # type: ignore[assignment]
        verdict["trial"] = parse_trial_quota(response.headers)
        receipt = data.get("receipt")
        receipt_id = receipt.get("id") if isinstance(receipt, dict) else None
        if verdict["receipt_verified"] and not is_trial_receipt_id(receipt_id):
            verdict["receipt_verified"] = False
            verdict["receipt_valid"] = False
            verdict["receipt_reason"] = "trial response carried a receipt id that is not trial_<uuid>"
        if self._require_verified_receipt and not verdict["receipt_verified"]:
            raise ReceiptVerificationError(
                verdict["receipt_reason"]
                or verdict["receipt_alert"]
                or "No Schema V5 receipt was returned.",
                verdict,
            )
        return verdict

    def close(self) -> None:
        """Close the underlying HTTP connection pool."""
        self._http.close()

    def __enter__(self) -> RamenTrialClient:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


def try_evaluate(input_text: str, *, bundle_id: str, **client_options: Any) -> TrialVerdict:
    """One-shot trial evaluation with a default :class:`RamenTrialClient`.

    *client_options* are the :class:`RamenTrialClient` keyword arguments.
    """
    with RamenTrialClient(**client_options) as client:
        return client.try_evaluate(input_text, bundle_id=bundle_id)
