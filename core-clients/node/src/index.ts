/**
 * @ramen-ai/node-core
 *
 * Agnostic Node.js core client for the ramen-ai PaaS evaluation API. Reusable
 * SDK shared across ramen-ai integrations (AGT middleware, GitHub Action, etc).
 *
 * Public surface:
 *   - RamenClient     — HTTP client for POST /api/v1/paas/evaluate
 *   - RamenClient.trial() / RamenTrialClient / tryEvaluate — public keyless
 *                       trial (POST /api/v1/paas/try), no API key
 *   - verifyReceipt   — V5 Ed25519 receipt verification (Web Crypto)
 *   - signedVerdictProblem — strict signed ALLOW/BLOCK verification
 *   - client.memory / client.bundles / client.receipts — Memory Mesh, bundle catalogue, receipt ledger
 *   - sha256Hex       — SHA-256 hex helper used by the verifier
 *   - RemoteForgeMemoryStore — ramen forge (community memory) HTTP client
 *   - RamenProvenanceEnvelope — shared `_ramen_provenance` envelope type
 */

export { RamenClient } from "./client.js";
export type {
  AttestationPayload,
  RamenClientOptions,
  EvaluateOptions,
} from "./client.js";

export { RamenTrialClient, tryEvaluate, parseTrialQuota } from "./trial.js";
export type { RamenTrialClientOptions, TryEvaluateOptions } from "./trial.js";

export {
  GovernanceDeniedException,
  GovernedGenerationException,
} from "./governed-errors.js";
export type {
  GenerateGovernedOptions,
  GovernedAccounting,
  GovernedAttemptMetadata,
  GovernedBlockedData,
  GovernedCompleteData,
  GovernedCompleteEvent,
  GovernedEvaluationSummary,
  GovernedGenerationOptions,
  GovernedHeartbeatEvent,
  GovernedProviderName,
  GovernedStatusEvent,
  GovernedStatusStage,
  GovernedStreamEvent,
  GovernedTokenUsage,
} from "./governed-types.js";

export {
  verifyReceipt,
  verifyAllowReceiptSignature,
  signedVerdictProblem,
  isTrialReceiptId,
  sha256Hex,
  AUDIT_PUBLIC_KEYS,
} from "./verifier.js";
export type { AllowReceiptCheck, SignedVerdictBinding } from "./verifier.js";
export { RamenApiError, ReceiptVerificationError, RamenTrialError, TrialLimitError } from "./errors.js";
export { BundlesApi, ReceiptsApi, RECEIPTS_MAX_LIMIT } from "./resources.js";
export type {
  BundleSummary,
  ListReceiptsOptions,
  ReceiptLedgerEntry,
  ReceiptLedgerPage,
} from "./resources.js";
export { BLOCK_CANDIDATE_SCHEMA, MemoryMeshApi, assertSubTenantId } from "./memory/MemoryMesh.js";
export type {
  BlockBatchesResult,
  BlockCandidate,
  BlockCandidateBatch,
  BlockCandidateDecision,
  BlockCandidateIngestResult,
  BlockCandidateLine,
  BlockCandidateLineResult,
  BlockCandidateList,
  BlockCandidateReviewResult,
  BlockCandidateStatus,
  BlockCandidateSummary,
  EraseResult,
  FixRequest,
  FixResult,
  LessonList,
  ListBlockCandidatesOptions,
  ListLessonsOptions,
  MemoryCallOptions,
  MemoryReceipt,
  MemoryReviewDecision,
  MemoryReviewStatus,
  MemoryViolation,
  RecallLesson,
  RecallRequest,
  RecallResult,
  RejectedBlockCandidate,
  ReviewQueueLesson,
  ReviewResult,
  SubTenant,
  SubTenantList,
  TrapRequest,
  TrapResult,
} from "./memory/MemoryMesh.js";
export {
  RemoteForgeMemoryStore,
  ForgeWriteError,
  buildProvenance,
} from "./memory/RemoteForgeMemoryStore.js";
export type {
  CorrectionExemplar,
  CorrectionExemplarPayload,
  MemoryLogger,
  RecordCorrectionResult,
  RemoteForgeMemoryStoreOptions,
  RetrieveExemplarsOptions,
} from "./memory/RemoteForgeMemoryStore.js";
export { PROVENANCE_VERSION } from "./types/provenance.js";
export type { RamenProvenanceEnvelope } from "./types/provenance.js";
export {
  SHIELD_CORE_IT_BUNDLE_ID,
  EU_AI_ACT_BASELINE_BUNDLE_ID,
  FINTECH_BANKING_INVARIANCE_BUNDLE_ID,
  INDUSTRIAL_IOT_ACTUATION_INVARIANCE_BUNDLE_ID,
  FINANCIAL_AUTHORIZATION_INVARIANCE_BUNDLE_ID,
  CONTRACTUAL_ELIGIBILITY_INVARIANCE_BUNDLE_ID,
  COMPLIANCE_PROVENANCE_INVARIANCE_BUNDLE_ID,
  PRODUCTION_BUNDLE_IDS,
  INDUSTRIAL_IOT_ACTUATION_INVARIANCE_POLICY_IDS,
  CREDIT_ADVERSE_ACTION_POLICY_ID,
  WIRE_DUAL_CONTROL_POLICY_ID,
  ROBOTICS_PHYSICAL_SAFETY_POLICY_ID,
  FORGE_DEFAULT_BASE_URL,
  TRIAL_PATH,
  TRIAL_MAX_BODY_BYTES,
  TRIAL_BUNDLE_IDS,
} from "./constants.js";

export type {
  RamenReceipt,
  Violation,
  PolicyResult,
  EvaluationResponse,
  VerificationResult,
  ComplianceVerdict,
  TrialQuota,
  TrialScope,
  TrialVerdict,
} from "./types.js";
