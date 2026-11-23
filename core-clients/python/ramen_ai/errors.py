"""Typed errors for the evaluation, ledger, bundle and Memory Mesh clients.

Governed generation keeps its own exceptions
(:class:`ramen_ai.GovernedGenerationException`, :class:`ramen_ai.GovernanceDeniedException`).
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import httpx

if TYPE_CHECKING:
    from .types import ComplianceVerdict, TrialQuota


class RamenApiError(httpx.HTTPStatusError):
    """The API answered with a non-success HTTP status.

    Subclasses :class:`httpx.HTTPStatusError`, so code that already catches that
    type keeps working. ``status`` is the HTTP status, ``code`` is the server's
    error code (for example ``AUTHORIZATION_REQUIRED``) or ``HTTP_<status>`` when
    the body carried none, and ``details`` is the server's optional detail
    payload. Transport failures (timeouts, DNS, TLS) are not wrapped: they
    propagate as :class:`httpx.TransportError`.
    """

    def __init__(
        self,
        message: str,
        *,
        request: httpx.Request,
        response: httpx.Response,
        code: str,
        details: Any = None,
    ) -> None:
        super().__init__(message, request=request, response=response)
        self.status: int = response.status_code
        self.code = code
        self.details = details


class ReceiptVerificationError(Exception):
    """``require_verified_receipt`` is on and the receipt did not verify.

    Treat it as a denial. ``verdict`` is the unverified result: never act on
    ``verdict["allowed"]``.
    """

    def __init__(self, reason: str, verdict: ComplianceVerdict) -> None:
        super().__init__(f"Receipt verification failed: {reason}")
        self.reason = reason
        self.verdict = verdict


class RamenTrialError(RamenApiError):
    """A non-success response from the public trial (``POST /api/v1/paas/try``).

    Subclasses :class:`RamenApiError`. ``code`` is the server's trial code, for
    example ``TRIAL_PAYLOAD_TOO_LARGE``, ``TRIAL_BUNDLE_NOT_ALLOWED`` or
    ``TRIAL_UNAVAILABLE``. ``quota`` holds the ``X-Ramen-Trial-*`` allowance and
    ``retry_after_seconds`` the ``Retry-After`` value when the server sent one.
    """

    def __init__(
        self,
        message: str,
        *,
        request: httpx.Request,
        response: httpx.Response,
        code: str,
        details: Any = None,
        quota: TrialQuota | None = None,
        retry_after_seconds: int | None = None,
    ) -> None:
        super().__init__(message, request=request, response=response, code=code, details=details)
        self.quota: TrialQuota = quota if quota is not None else {}
        self.retry_after_seconds = retry_after_seconds


class TrialLimitError(RamenTrialError):
    """HTTP 429 from the public trial: the daily allowance for ``scope`` is used up.

    ``scope`` is ``network``, ``asn``, ``global``, ``burst`` or ``unknown``.
    ``reset_epoch_seconds`` is the next 00:00 UTC reset and ``signup_url`` is
    where to create an account, both when the server reported them.
    """

    def __init__(
        self,
        message: str,
        *,
        request: httpx.Request,
        response: httpx.Response,
        code: str,
        details: Any = None,
        quota: TrialQuota | None = None,
        retry_after_seconds: int | None = None,
        scope: str = "unknown",
        reset_epoch_seconds: int | None = None,
        signup_url: str | None = None,
    ) -> None:
        super().__init__(
            message,
            request=request,
            response=response,
            code=code,
            details=details,
            quota=quota,
            retry_after_seconds=retry_after_seconds,
        )
        self.scope = scope
        self.reset_epoch_seconds = reset_epoch_seconds
        self.signup_url = signup_url
