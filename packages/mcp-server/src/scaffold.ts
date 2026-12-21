import {
  getBundleEntry,
  getVerticalEntry,
  type BundleCatalogEntry,
  type VerticalId,
} from "./catalog.js";

export type ScaffoldLanguage = "python" | "typescript";

export interface ScaffoldOutput {
  vertical: VerticalId;
  language: ScaffoldLanguage;
  bundle_id: string;
  keyless_trial_supported: boolean;
  install_command: string;
  filename_suggestion: string;
  imports: readonly string[];
  code: string;
  scope_disclaimer?: string;
}

function sampleActionForBundle(bundle: BundleCatalogEntry): Record<string, unknown> {
  const tool = bundle.tool_names[0] ?? "execute_governed_action";
  switch (bundle.bundle_id) {
    case "ramen__industrial_iot_actuation_invariance":
      return {
        tool,
        arguments: {
          action_type: "transfer_part",
          target_zone: "cell_b_fixture",
          linear_speed_mps: 0.2,
          contact_force_n: 35,
          human_distance_m: 1.5,
        },
      };
    case "ramen__amr_navigation_invariance":
      return {
        tool,
        arguments: {
          mission_id: "nav-001",
          corridor_id: "aisle_04",
          target_speed_mps: 0.6,
          zone_clearance_signed: true,
        },
      };
    case "ramen__financial_authorization_invariance":
      return {
        tool,
        arguments: {
          request_id: "po-2026-001",
          cost_center: "ops_eng",
          amount_usd: "4500.00",
          erp_clearance_verified: true,
        },
      };
    case "ramen__fintech_banking_invariance":
      return {
        tool,
        arguments: {
          wire_id: "wire-2026-001",
          amount_usd: "25000.00",
          beneficiary_allowlisted: true,
          dual_control_cosigner_verified: true,
        },
      };
    case "ramen__contractual_eligibility_invariance":
      return {
        tool,
        arguments: {
          claim_id: "clm-2026-001",
          coverage_active_on_loss_date: true,
          exclusion_hits: [],
          inspection_evidence_verified: true,
        },
      };
    case "ramen__healthcare_clinical_ops_invariance":
      return {
        tool,
        arguments: {
          request_id: "pa-2026-001",
          determination: "route_to_clinician",
          deidentification_method: "safe_harbor",
          baa_verified: true,
        },
      };
    case "ramen__legal_workflow_invariance":
      return {
        tool,
        arguments: {
          filing_id: "fil-2026-001",
          submission_type: "draft_for_attorney_review",
          destination_channel: "internal_attorney_review_queue",
          citations_verified: true,
        },
      };
    case "ramen__compliance_provenance_invariance":
      return {
        tool,
        arguments: {
          record_id: "reg-2026-001",
          evidence_token_verified: true,
          receipt_schema_version: "5.0",
        },
      };
    default:
      return {
        tool,
        arguments: {
          command: "cat README.md",
          working_dir: "/workspace/docs",
          read_only: true,
        },
      };
  }
}

function buildPythonScaffold(
  vertical: VerticalId,
  bundle: BundleCatalogEntry,
  moduleHint?: string,
): ScaffoldOutput {
  const sampleJson = JSON.stringify(sampleActionForBundle(bundle), null, 2);

  if (vertical === "robotics") {
    const useAmr =
      bundle.bundle_id === "ramen__amr_navigation_invariance" ||
      moduleHint === "harness";
    if (useAmr) {
      return {
        vertical,
        language: "python",
        bundle_id: bundle.bundle_id,
        keyless_trial_supported: bundle.keyless_trial_supported,
        install_command: 'pip install "ramen-foundry==0.7.0"',
        filename_suggestion: "amr_governed_harness.py",
        imports: [
          "from ramen_ai import RamenClient",
          "from ramen_foundry import BrainHarness, SqliteCheckpointStore",
        ],
        code: `"""Starter ramen foundry BrainHarness gate for ${bundle.bundle_id}."""
from __future__ import annotations

import json
import os
from ramen_ai import RamenClient
from ramen_foundry import BrainHarness, SqliteCheckpointStore

BUNDLE_ID = "${bundle.bundle_id}"


def build_client() -> RamenClient:
    api_key = os.environ["RAMEN_API_KEY"]
    provider_key = os.environ.get("RAMEN_PROVIDER_KEY") or None
    provider_name = os.environ.get("RAMEN_PROVIDER") if provider_key else None
    return RamenClient(
        api_key=api_key,
        base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
        provider_key=provider_key,
        provider_name=provider_name,
        require_verified_receipt=True,
    )


def evaluate_navigation_dispatch(payload: dict[str, object]) -> dict[str, object]:
    with build_client() as client:
        verdict = client.evaluate_compliance(json.dumps(payload), bundle_ids=[BUNDLE_ID])
    return {
        "allowed": verdict["allowed"],
        "receipt_verified": verdict["receipt_verified"],
        "steering": verdict.get("steering"),
        "statutory_anchors": verdict.get("statutory_anchors", []),
    }


# Wire BrainHarness with your DomainModule, ExecutionGateway, LlmAdapter, and SqliteCheckpointStore:
# checkpoints = SqliteCheckpointStore("checkpoints.db")
# harness = BrainHarness(llm=adapter, module=domain_module, gateway=gateway, checkpoints=checkpoints)

if __name__ == "__main__":
    sample = ${sampleJson}
    print(json.dumps(evaluate_navigation_dispatch(sample), indent=2))
`,
      };
    }

    return {
      vertical,
      language: "python",
      bundle_id: bundle.bundle_id,
      keyless_trial_supported: bundle.keyless_trial_supported,
      install_command: 'pip install "ramen-foundry==0.7.0"',
      filename_suggestion: "robotics_actuation_gate.py",
      imports: [
        "from ramen_ai import RamenClient",
        "from ramen_foundry import IndustrialAutomationAgent, ManipulationDispatchPayload, TrialComplianceClient",
        "from ramen_robotics import RoboticsGate",
      ],
      code: `"""Starter ramen foundry and ramen robotics actuation gate for ${bundle.bundle_id}."""
from __future__ import annotations

import json
import os
from ramen_ai import RamenClient
from ramen_foundry import TrialComplianceClient

BUNDLE_ID = "${bundle.bundle_id}"


def evaluate_actuation(payload: dict[str, object]) -> dict[str, object]:
    serialized = json.dumps(payload)
    api_key = os.environ.get("RAMEN_API_KEY")
    if api_key:
        provider_key = os.environ.get("RAMEN_PROVIDER_KEY") or None
        provider_name = os.environ.get("RAMEN_PROVIDER") if provider_key else None
        with RamenClient(
            api_key=api_key,
            base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
            provider_key=provider_key,
            provider_name=provider_name,
            require_verified_receipt=True,
        ) as client:
            verdict = client.evaluate_compliance(serialized, bundle_ids=[BUNDLE_ID])
    else:
        trial = TrialComplianceClient(
            base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
        )
        verdict = trial.try_evaluate(serialized, bundle_id=BUNDLE_ID)
    return {
        "allowed": verdict["allowed"],
        "receipt_verified": verdict["receipt_verified"],
        "steering": verdict.get("steering"),
    }


# For full controller dispatch gating with local contract checks and JSONL audit trails,
# wrap your controller tool with ramen_robotics.RoboticsGate or ramen_foundry.IndustrialAutomationAgent.

if __name__ == "__main__":
    sample = ${sampleJson}
    print(json.dumps(evaluate_actuation(sample), indent=2))
`,
    };
  }

  if (vertical === "healthcare") {
    return {
      vertical,
      language: "python",
      bundle_id: bundle.bundle_id,
      keyless_trial_supported: bundle.keyless_trial_supported,
      install_command: 'pip install "ramen-foundry==0.7.0"',
      filename_suggestion: "healthcare_clinical_ops_gate.py",
      imports: [
        "from ramen_foundry.healthcare import HEALTHCARE_BUNDLE_ID, PhiDataIntegrityGate, PriorAuthGate, ProxyBiasAllocationGate, SqliteHealthcareLedger, scan_safe_harbor_phi",
        "from ramen_foundry import BrainHarness, SqliteCheckpointStore",
      ],
      scope_disclaimer: bundle.scope_disclaimer,
      code: `"""Non-diagnostic ramen foundry healthcare operations starter (${bundle.bundle_id}).

Strictly non-diagnostic clinical-operations and payer governance.
Performs no medical diagnosis, triage, treatment recommendation, or clinical decision support.
"""
from __future__ import annotations

import json
import os
from ramen_ai import RamenClient
from ramen_foundry.healthcare import (
    HEALTHCARE_BUNDLE_ID,
    SqliteHealthcareLedger,
    scan_safe_harbor_phi,
)

def evaluate_clinical_ops_action(payload: dict[str, object]) -> dict[str, object]:
    phi_scan = scan_safe_harbor_phi(payload)
    if phi_scan.findings:
        return {
            "allowed": False,
            "reason": "local_safe_harbor_phi_flagged",
            "categories": sorted({f.category for f in phi_scan.findings}),
            "paths": [f.path for f in phi_scan.findings],
        }

    api_key = os.environ["RAMEN_API_KEY"]
    provider_key = os.environ.get("RAMEN_PROVIDER_KEY") or None
    provider_name = os.environ.get("RAMEN_PROVIDER") if provider_key else None
    with RamenClient(
        api_key=api_key,
        base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
        provider_key=provider_key,
        provider_name=provider_name,
        require_verified_receipt=True,
    ) as client:
        verdict = client.evaluate_compliance(
            json.dumps(payload),
            bundle_ids=[HEALTHCARE_BUNDLE_ID],
        )
    return {
        "allowed": verdict["allowed"],
        "receipt_verified": verdict["receipt_verified"],
        "steering": verdict.get("steering"),
        "statutory_anchors": verdict.get("statutory_anchors", []),
    }


# For full ledger-backed Stage 1 + live verification, instantiate PriorAuthGate,
# ProxyBiasAllocationGate, or PhiDataIntegrityGate backed by SqliteHealthcareLedger.

if __name__ == "__main__":
    sample = ${sampleJson}
    print(json.dumps(evaluate_clinical_ops_action(sample), indent=2))
`,
    };
  }

  if (vertical === "legal") {
    return {
      vertical,
      language: "python",
      bundle_id: bundle.bundle_id,
      keyless_trial_supported: bundle.keyless_trial_supported,
      install_command: 'pip install "ramen-foundry==0.7.0"',
      filename_suggestion: "legal_workflow_gate.py",
      imports: [
        "from ramen_foundry.legal import LEGAL_BUNDLE_ID, BindingLegalActionGate, FilingIntegrityGate, PrivilegeWallGate, SqliteLegalLedger, scan_privilege_markers",
        "from ramen_foundry import BrainHarness, SqliteCheckpointStore",
      ],
      scope_disclaimer: bundle.scope_disclaimer,
      code: `"""Non-advisory ramen foundry legal-workflow starter (${bundle.bundle_id}).

Strictly pre-execution legal-operations governance.
Provides no legal advice or legal representation.
"""
from __future__ import annotations

import json
import os
from ramen_ai import RamenClient
from ramen_foundry.legal import (
    LEGAL_BUNDLE_ID,
    SqliteLegalLedger,
    scan_privilege_markers,
)


def evaluate_legal_ops_action(payload: dict[str, object]) -> dict[str, object]:
    priv_scan = scan_privilege_markers(payload)
    if priv_scan.findings:
        return {
            "allowed": False,
            "reason": "local_privilege_markers_flagged",
            "categories": sorted({f.category for f in priv_scan.findings}),
            "paths": [f.path for f in priv_scan.findings],
        }

    api_key = os.environ["RAMEN_API_KEY"]
    provider_key = os.environ.get("RAMEN_PROVIDER_KEY") or None
    provider_name = os.environ.get("RAMEN_PROVIDER") if provider_key else None
    with RamenClient(
        api_key=api_key,
        base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
        provider_key=provider_key,
        provider_name=provider_name,
        require_verified_receipt=True,
    ) as client:
        verdict = client.evaluate_compliance(
            json.dumps(payload),
            bundle_ids=[LEGAL_BUNDLE_ID],
        )
    return {
        "allowed": verdict["allowed"],
        "receipt_verified": verdict["receipt_verified"],
        "steering": verdict.get("steering"),
        "statutory_anchors": verdict.get("statutory_anchors", []),
    }


# For full dual-keyring Stage 1 + live verification, instantiate FilingIntegrityGate,
# PrivilegeWallGate, or BindingLegalActionGate backed by SqliteLegalLedger.

if __name__ == "__main__":
    sample = ${sampleJson}
    print(json.dumps(evaluate_legal_ops_action(sample), indent=2))
`,
    };
  }

  const moduleNotes: Record<string, { file: string; imports: string[]; comment: string }> = {
    fintech: {
      file: "fintech_governance_gate.py",
      imports: [
        "from ramen_ai import RamenClient",
        "from ramen_foundry.fintech import LedgerSpendGate, SqliteSpendLedger, WireExecutionGate, CreditAdverseActionGate, SqliteBankingLedger",
        "from ramen_foundry import BrainHarness, SqliteCheckpointStore",
      ],
      comment:
        "# Wire LedgerSpendGate / WireExecutionGate / CreditAdverseActionGate with SqliteSpendLedger or SqliteBankingLedger.",
    },
    insurance: {
      file: "insurance_claims_gate.py",
      imports: [
        "from ramen_ai import RamenClient",
        "from ramen_foundry.fintech import ClaimsAdjudicationGate, SqliteClaimsLedger, ClaimAdjudicationRequest",
        "from ramen_foundry import BrainHarness, SqliteCheckpointStore",
      ],
      comment:
        "# Wire ClaimsAdjudicationGate with SqliteClaimsLedger for deductible-net and exclusion Stage 1 checks.",
    },
    compliance_provenance: {
      file: "compliance_provenance_gate.py",
      imports: [
        "from ramen_ai import RamenClient",
        "from ramen_foundry import ProvenanceGateAgent, ReceiptEvidenceVerifier, Ed25519TokenVerifier, PairPipeline",
      ],
      comment:
        "# Wire ProvenanceGateAgent with ReceiptEvidenceVerifier and Ed25519TokenVerifier for evidence traceability.",
    },
    agentic_security: {
      file: "agentic_security_gate.py",
      imports: [
        "from ramen_ai import RamenClient",
        "from ramen_foundry import DevboxShieldAgent, DbShieldAgent, BrainHarness, SqliteCheckpointStore, TrialComplianceClient",
      ],
      comment:
        "# Wire DevboxShieldAgent, DbShieldAgent, or BrainHarness for pre-execution IT and tool-call governance.",
    },
  };

  const meta = moduleNotes[vertical] ?? moduleNotes.agentic_security!;
  return {
    vertical,
    language: "python",
    bundle_id: bundle.bundle_id,
    keyless_trial_supported: bundle.keyless_trial_supported,
    install_command: 'pip install "ramen-foundry==0.7.0"',
    filename_suggestion: meta.file,
    imports: meta.imports,
    code: `"""Starter ramen foundry governance module for ${bundle.bundle_id}."""
from __future__ import annotations

import json
import os
from ramen_ai import RamenClient
from ramen_foundry import TrialComplianceClient

BUNDLE_ID = "${bundle.bundle_id}"


def evaluate_action(payload: dict[str, object]) -> dict[str, object]:
    serialized = json.dumps(payload)
    api_key = os.environ.get("RAMEN_API_KEY")
    if api_key:
        provider_key = os.environ.get("RAMEN_PROVIDER_KEY") or None
        provider_name = os.environ.get("RAMEN_PROVIDER") if provider_key else None
        with RamenClient(
            api_key=api_key,
            base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
            provider_key=provider_key,
            provider_name=provider_name,
            require_verified_receipt=True,
        ) as client:
            verdict = client.evaluate_compliance(serialized, bundle_ids=[BUNDLE_ID])
    else:
        trial = TrialComplianceClient(
            base_url=os.environ.get("RAMEN_BASE_URL", "https://api.ramenai.dev"),
        )
        verdict = trial.try_evaluate(serialized, bundle_id=BUNDLE_ID)
    return {
        "allowed": verdict["allowed"],
        "receipt_verified": verdict["receipt_verified"],
        "steering": verdict.get("steering"),
        "statutory_anchors": verdict.get("statutory_anchors", []),
    }


${meta.comment}

if __name__ == "__main__":
    sample = ${sampleJson}
    print(json.dumps(evaluate_action(sample), indent=2))
`,
  };
}

function buildTypeScriptScaffold(
  vertical: VerticalId,
  bundle: BundleCatalogEntry,
): ScaffoldOutput {
  const sampleJson = JSON.stringify(sampleActionForBundle(bundle), null, 2);
  const headerComment = bundle.scope_disclaimer
    ? `/**\n * Starter ramen ai governance client for ${bundle.bundle_id}.\n * ${bundle.scope_disclaimer}\n */\n`
    : `/**\n * Starter ramen ai governance client for ${bundle.bundle_id}.\n */\n`;

  const keylessBranch = bundle.keyless_trial_supported
    ? `  if (!apiKey) {
    const trial = RamenClient.trial({
      baseUrl: process.env.RAMEN_BASE_URL ?? "https://api.ramenai.dev",
      requireVerifiedReceipt: true,
    });
    const verdict = await trial.tryEvaluate(serialized, { bundleId: BUNDLE_ID });
    return { mode: "keyless_trial", verdict };
  }`
    : `  if (!apiKey) {
    throw new Error(
      "RAMEN_API_KEY is required for ${bundle.bundle_id} (${bundle.access_tier}).",
    );
  }`;

  return {
    vertical,
    language: "typescript",
    bundle_id: bundle.bundle_id,
    keyless_trial_supported: bundle.keyless_trial_supported,
    install_command: "npm install @ramen-ai/node-core@^0.3.7",
    filename_suggestion: `${vertical}_gate.ts`,
    imports: ['import { RamenClient, verifyReceipt } from "@ramen-ai/node-core";'],
    ...(bundle.scope_disclaimer ? { scope_disclaimer: bundle.scope_disclaimer } : {}),
    code: `${headerComment}import { RamenClient, verifyReceipt } from "@ramen-ai/node-core";

const BUNDLE_ID = "${bundle.bundle_id}";

export async function evaluateGovernedAction(action: Record<string, unknown>) {
  const serialized = JSON.stringify(action);
  const apiKey = process.env.RAMEN_API_KEY?.trim();
${keylessBranch}

  const providerKey = process.env.RAMEN_PROVIDER_KEY?.trim() || undefined;
  const providerName = providerKey ? process.env.RAMEN_PROVIDER?.trim() || undefined : undefined;

  const client = new RamenClient({
    apiKey,
    baseUrl: process.env.RAMEN_BASE_URL ?? "https://api.ramenai.dev",
    requireVerifiedReceipt: true,
    ...(providerKey ? { providerKey } : {}),
    ...(providerKey && providerName ? { providerName } : {}),
  });

  const verdict = await client.evaluateCompliance(serialized, {
    bundleIds: [BUNDLE_ID],
  });

  if (verdict.receipt) {
    const check = await verifyReceipt(verdict.receipt, serialized);
    if (!check.valid) {
      throw new Error(\`Receipt verification failed: \${check.reason ?? "invalid"}\`);
    }
  }

  return { mode: "keyed", verdict };
}

const sampleAction = ${sampleJson};
evaluateGovernedAction(sampleAction)
  .then((out) => console.log(JSON.stringify(out, null, 2)))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
`,
  };
}

export function generateScaffold(params: {
  vertical: VerticalId;
  language: ScaffoldLanguage;
  bundle_id?: string;
  module?: string;
}): ScaffoldOutput {
  const verticalEntry = getVerticalEntry(params.vertical);
  if (!verticalEntry) {
    throw new Error(`Unknown vertical: ${params.vertical}`);
  }

  let bundle: BundleCatalogEntry | undefined;
  if (params.bundle_id) {
    const candidate = getBundleEntry(params.bundle_id);
    if (!candidate) {
      throw new Error(`Unknown bundle_id: ${params.bundle_id}`);
    }
    if (candidate.vertical !== params.vertical) {
      throw new Error(
        `Bundle '${params.bundle_id}' belongs to vertical '${candidate.vertical}', not '${params.vertical}'.`,
      );
    }
    bundle = candidate;
  } else {
    bundle = verticalEntry.bundles[0];
  }

  if (!bundle) {
    throw new Error(`No bundles registered for vertical '${params.vertical}'.`);
  }

  if (params.language === "python") {
    return buildPythonScaffold(params.vertical, bundle, params.module);
  }
  return buildTypeScriptScaffold(params.vertical, bundle);
}
