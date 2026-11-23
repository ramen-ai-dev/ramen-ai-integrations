"""Shared verdict construction for ``RamenClient`` and ``RamenTrialClient``.

Verifies the Schema V5 receipt against the response and the evaluated input,
then shapes the :class:`ramen_ai.types.ComplianceVerdict`. One implementation
backs both the authenticated and the public trial evaluation paths.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .types import ComplianceVerdict
from .verifier import VERDICT_ALLOW, VERDICT_BLOCK, signed_verdict_problem


def build_verdict(
    data: dict[str, Any],
    input_text: str,
    public_keys: Mapping[str, str],
) -> ComplianceVerdict:
    """Verify the receipt (if present) and shape the normalized verdict."""
    allowed: bool = data.get("allowed", False)
    resolved_policy_ids: list[str] = data.get("policy_ids", [])
    executed_at: str = data.get("executed_at", "")
    total_violations: list[dict[str, Any]] = data.get("total_violations", [])
    results: list[dict[str, Any]] = data.get("results", [])
    statutory_anchors: list[str] | None = data.get("statutory_anchors")
    receipt: dict[str, Any] | None = data.get("receipt")
    receipt_alert: str | None = data.get("receipt_alert")

    receipt_valid: bool | None = None
    receipt_reason: str | None = None

    if receipt and receipt.get("canonical_payload"):
        # The signed verdict must match the response's own ``allowed``, and
        # the signed timestamp, policy ids and anchors must match the response.
        receipt_reason = signed_verdict_problem(
            receipt,
            input_text,
            VERDICT_ALLOW if allowed is True else VERDICT_BLOCK,
            public_keys=public_keys,
            binding={
                "executed_at": executed_at,
                "policy_ids": resolved_policy_ids,
                "statutory_anchors": statutory_anchors,
            },
        )
        receipt_valid = receipt_reason is None

    steering_parts: list[str] = []
    for v in total_violations:
        instr = v.get("recovery_instruction")
        if instr:
            steering_parts.append(instr)
    for r in results:
        instr = r.get("instruction")
        if instr:
            steering_parts.append(instr)

    return {
        "allowed": allowed,
        "receipt_verified": receipt_valid is True,
        "receipt_valid": receipt_valid,
        "receipt_reason": receipt_reason,
        "receipt_alert": receipt_alert,
        "steering": " | ".join(steering_parts) if steering_parts else None,
        "policy_ids": resolved_policy_ids,
        "data": data,  # type: ignore[typeddict-item]
    }
