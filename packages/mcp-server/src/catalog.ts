export type VerticalId =
  | "robotics"
  | "fintech"
  | "insurance"
  | "healthcare"
  | "legal"
  | "compliance_provenance"
  | "agentic_security";

export type AccessTier =
  | "trial_or_keyed"
  | "developer_byok_or_enterprise"
  | "enterprise";

export interface BundleCatalogEntry {
  bundle_id: string;
  vertical: VerticalId;
  name: string;
  description: string;
  keyless_trial_supported: boolean;
  access_tier: AccessTier;
  tool_names: readonly string[];
  scope_disclaimer?: string;
}

export interface VerticalCatalogEntry {
  vertical: VerticalId;
  title: string;
  summary: string;
  foundry_package: string;
  foundry_modules: readonly string[];
  robotics_modules?: readonly string[];
  node_core_package: string;
  bundles: readonly BundleCatalogEntry[];
  scope_disclaimer?: string;
}

const HEALTHCARE_DISCLAIMER =
  "Strictly non-diagnostic clinical-operations and payer governance. Performs no medical diagnosis, triage, treatment recommendation, or clinical decision support.";

const LEGAL_DISCLAIMER =
  "Strictly non-advisory pre-execution legal-operations governance. Provides no legal advice or legal representation.";

export const BUNDLE_CATALOG: readonly BundleCatalogEntry[] = Object.freeze([
  {
    bundle_id: "ramen__industrial_iot_actuation_invariance",
    vertical: "robotics",
    name: "Industrial IoT & Robotics Actuation Invariance",
    description:
      "Pre-execution physical safety, biomechanical speed and force limits, and industrial actuation invariants.",
    keyless_trial_supported: true,
    access_tier: "trial_or_keyed",
    tool_names: ["dispatch_manipulation"],
  },
  {
    bundle_id: "ramen__amr_navigation_invariance",
    vertical: "robotics",
    name: "AMR Navigation & Fleet Mission Invariance",
    description:
      "Autonomous mobile robot navigation, aisle clearance, speed de-rating, and fleet mission dispatch invariants.",
    keyless_trial_supported: false,
    access_tier: "developer_byok_or_enterprise",
    tool_names: ["dispatch_navigation_goal"],
  },
  {
    bundle_id: "ramen__financial_authorization_invariance",
    vertical: "fintech",
    name: "Financial Authorization Invariance",
    description:
      "Corporate spend authorization enforcing platform limits, ERP budget clearance, and dual-control approvals.",
    keyless_trial_supported: true,
    access_tier: "trial_or_keyed",
    tool_names: ["authorize_corporate_spend"],
  },
  {
    bundle_id: "ramen__fintech_banking_invariance",
    vertical: "fintech",
    name: "FinTech & Banking Invariance",
    description:
      "Commercial wire dual-control verification and credit adverse action compliance invariants.",
    keyless_trial_supported: true,
    access_tier: "trial_or_keyed",
    tool_names: ["execute_commercial_wire", "issue_adverse_action_notice"],
  },
  {
    bundle_id: "ramen__contractual_eligibility_invariance",
    vertical: "insurance",
    name: "Contractual Eligibility & Claims Invariance",
    description:
      "Coverage date validation, exclusion clause enforcement, verified inspection evidence, and scheduled limits.",
    keyless_trial_supported: true,
    access_tier: "trial_or_keyed",
    tool_names: ["adjudicate_insurance_claim"],
  },
  {
    bundle_id: "ramen__healthcare_clinical_ops_invariance",
    vertical: "healthcare",
    name: "Healthcare Clinical Operations Invariance",
    description:
      "Non-diagnostic utilization determination, operational resource allocation, and clinical data exchange invariants.",
    keyless_trial_supported: false,
    access_tier: "enterprise",
    tool_names: [
      "submit_utilization_determination",
      "allocate_clinical_ops_resource",
      "execute_clinical_data_exchange",
    ],
    scope_disclaimer: HEALTHCARE_DISCLAIMER,
  },
  {
    bundle_id: "ramen__legal_workflow_invariance",
    vertical: "legal",
    name: "Legal Workflow Invariance",
    description:
      "Non-advisory filing citation integrity, confidentiality and ethical-wall boundaries, and binding action authority checks.",
    keyless_trial_supported: false,
    access_tier: "enterprise",
    tool_names: [
      "submit_legal_filing",
      "disclose_or_access_legal_matter_data",
      "execute_binding_legal_action",
    ],
    scope_disclaimer: LEGAL_DISCLAIMER,
  },
  {
    bundle_id: "ramen__compliance_provenance_invariance",
    vertical: "compliance_provenance",
    name: "Compliance Provenance Invariance",
    description:
      "Verified cryptographic evidence tokens and freshness checks before regulated records are submitted or routed.",
    keyless_trial_supported: true,
    access_tier: "trial_or_keyed",
    tool_names: ["submit_regulated_record"],
  },
  {
    bundle_id: "ramen__shield_core_it",
    vertical: "agentic_security",
    name: "Shield Core IT Security",
    description:
      "Destructive execution blocking, infrastructure abuse prevention, secret exfiltration defense, and indirect prompt injection controls.",
    keyless_trial_supported: true,
    access_tier: "trial_or_keyed",
    tool_names: ["execute_shell_command", "query_database", "fetch_external_resource"],
  },
]);

export const ALL_BUNDLE_IDS: readonly string[] = Object.freeze(
  BUNDLE_CATALOG.map((entry) => entry.bundle_id),
);

export const TRIAL_SUPPORTED_BUNDLE_IDS: readonly string[] = Object.freeze(
  BUNDLE_CATALOG.filter((entry) => entry.keyless_trial_supported).map(
    (entry) => entry.bundle_id,
  ),
);

const BUNDLE_BY_ID = new Map<string, BundleCatalogEntry>(
  BUNDLE_CATALOG.map((entry) => [entry.bundle_id, entry]),
);

function bundlesFor(vertical: VerticalId): readonly BundleCatalogEntry[] {
  return Object.freeze(BUNDLE_CATALOG.filter((entry) => entry.vertical === vertical));
}

export const VERTICAL_CATALOG: readonly VerticalCatalogEntry[] = Object.freeze([
  {
    vertical: "robotics",
    title: "Robotics & Physical Actuation",
    summary:
      "Pre-dispatch physical safety and mobile navigation governance for manipulation arms, workcells, and AMR fleets.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.templates: IndustrialAutomationAgent, ManipulationDispatchPayload, manipulation_payload_problem",
      "ramen_foundry.harness: BrainHarness, SqliteCheckpointStore, FoundryMemoryPort",
    ],
    robotics_modules: [
      "ramen_robotics: RoboticsGate, GateDecision, Outcome, verify_audit_file",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("robotics"),
  },
  {
    vertical: "fintech",
    title: "FinTech & Treasury Operations",
    summary:
      "Deterministic spend limits, ERP clearance checks, dual-control wire execution, and credit adverse action controls.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.fintech: LedgerSpendGate, SqliteSpendLedger, PreSignVaultGuard, WireExecutionGate, CreditAdverseActionGate, SqliteBankingLedger, wire_signing_payload",
      "ramen_foundry.templates: AuthorizationGateAgent",
      "ramen_foundry.harness: BrainHarness, SqliteCheckpointStore",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("fintech"),
  },
  {
    vertical: "insurance",
    title: "Insurance Claims & Eligibility",
    summary:
      "Contractual coverage verification, exclusion checks, deductible-net accounting, and inspection evidence enforcement.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.fintech: ClaimsAdjudicationGate, SqliteClaimsLedger, ClaimAdjudicationRequest",
      "ramen_foundry.templates: EligibilityGateAgent",
      "ramen_foundry.harness: BrainHarness, SqliteCheckpointStore",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("insurance"),
  },
  {
    vertical: "healthcare",
    title: "Healthcare Clinical Operations (Non-Diagnostic)",
    summary:
      "Non-diagnostic utilization management, operational resource allocation equity, and Safe Harbor PHI exchange governance.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.healthcare: PriorAuthGate, ProxyBiasAllocationGate, PhiDataIntegrityGate, SqliteHealthcareLedger, scan_safe_harbor_phi, redact_safe_harbor_phi, clinician_outcome_hash",
      "ramen_foundry.harness: BrainHarness, SqliteCheckpointStore",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("healthcare"),
    scope_disclaimer: HEALTHCARE_DISCLAIMER,
  },
  {
    vertical: "legal",
    title: "Legal Workflow Governance (Non-Advisory)",
    summary:
      "Non-advisory filing citation checks, confidentiality and ethical-wall controls, and counsel/client binding execution authority.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.legal: FilingIntegrityGate, PrivilegeWallGate, BindingLegalActionGate, SqliteLegalLedger, scan_privilege_markers, redact_privilege_text, binding_commitment_hash, filing_outcome_hash",
      "ramen_foundry.harness: BrainHarness, SqliteCheckpointStore",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("legal"),
    scope_disclaimer: LEGAL_DISCLAIMER,
  },
  {
    vertical: "compliance_provenance",
    title: "Compliance Provenance & Evidence Traceability",
    summary:
      "Cryptographic receipt chaining, evidence freshness verification, and audit-ready DPO pair curation.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.templates: ProvenanceGateAgent, ReceiptEvidenceVerifier, VerifiedReceipt",
      "ramen_foundry.core: Ed25519TokenVerifier, SqliteBlockStore",
      "ramen_foundry.pairs: PairPipeline, export_dpo_jsonl",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("compliance_provenance"),
  },
  {
    vertical: "agentic_security",
    title: "Agentic Security & Core IT Defense",
    summary:
      "Pre-execution firewalling for shell commands, database queries, and outbound tool actions with signed receipts.",
    foundry_package: "ramen-foundry==0.7.0",
    foundry_modules: [
      "ramen_foundry.templates: DevboxShieldAgent, DbShieldAgent, ScoutShieldAgent, GovernedToolAgent",
      "ramen_foundry.harness: BrainHarness, SqliteCheckpointStore, FoundryMemoryPort",
      "ramen_foundry.trial: TrialComplianceClient",
    ],
    node_core_package: "@ramen-ai/node-core@^0.3.7",
    bundles: bundlesFor("agentic_security"),
  },
]);

export const ALL_VERTICAL_IDS: readonly VerticalId[] = Object.freeze(
  VERTICAL_CATALOG.map((entry) => entry.vertical),
);

const VERTICAL_BY_ID = new Map<VerticalId, VerticalCatalogEntry>(
  VERTICAL_CATALOG.map((entry) => [entry.vertical, entry]),
);

export function getBundleEntry(bundleId: string): BundleCatalogEntry | undefined {
  return BUNDLE_BY_ID.get(bundleId);
}

export function getVerticalEntry(vertical: VerticalId): VerticalCatalogEntry | undefined {
  return VERTICAL_BY_ID.get(vertical);
}

export function listVerticalEntries(
  verticalFilter?: VerticalId,
): readonly VerticalCatalogEntry[] {
  if (!verticalFilter) return VERTICAL_CATALOG;
  const entry = VERTICAL_BY_ID.get(verticalFilter);
  return entry ? [entry] : [];
}
