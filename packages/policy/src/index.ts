export {
  CAPABILITIES,
  CapabilitySchema,
  EFFECTS,
  EffectSchema,
  GRANT_KINDS,
  GrantKindSchema,
  MATRIX_DEFAULTS,
  VOCABULARY_VERSION,
  capabilitySpec,
  capabilitySpecs,
  effectRank,
  grantKindAllowed,
  isNever,
  reachesOthers,
  type Capability,
  type CapabilitySpec,
  type Effect,
  type GrantKind,
  type MatrixDefault,
  type ScopeTarget,
} from "./capabilities.js";
export { renderMatrixMarkdown } from "./matrix-doc.js";
export {
  ActionScopeSchema,
  emailDomain,
  extractScope,
  normaliseRecipient,
  normaliseSite,
  type ActionScope,
  type ScopeExtractor,
} from "./scope.js";
export {
  DATA_CLASSES,
  DataClassSchema,
  TIERS,
  TierSchema,
  UNKNOWN_RELAYS_PER_DAY,
  actAccess,
  dataAccess,
  type Access,
  type ActAccess,
  type DataClass,
  type Tier,
} from "./tiers.js";
export {
  MODES,
  ModeSchema,
  PolicyDescriptorError,
  PolicyDescriptorSchema,
  defineTool,
  unmappedThirdPartyDescriptor,
  type Idempotency,
  type Mode,
  type PolicyDescriptor,
  type ToolDefinition,
  type Undo,
} from "./descriptor.js";
export { VendorHintsSchema, tightenWithVendorHints, type VendorHints } from "./vendor-hints.js";
export {
  DAY,
  GrantSchema,
  HOUR,
  UNUSED_GRANT_TTL,
  coveredByApproval,
  findMatchingGrant,
  grantMismatch,
  isGrantLive,
  targetCovers,
  type ContentBounds,
  type CoveredAction,
  type Grant,
  type GrantMismatch,
  type GrantQuery,
  type GrantTarget,
} from "./grants.js";
export {
  CHAT_IDLE_TTL,
  ONCE_TTL,
  STANDING_TTL,
  TASK_MAX_TTL,
  chatGrantExpiry,
  defaultGrantExpiry,
  type ExpiryInput,
} from "./grant-expiry.js";
export {
  DecisionContextSchema,
  ManifestEntrySchema,
  RunSchema,
  type Actor,
  type DecisionContext,
  type ManifestEntry,
  type Run,
} from "./context.js";
export { manifestCovers } from "./manifest.js";
export { OUTCOMES, REASONS, type Decision, type Outcome, type ReasonCode } from "./decision.js";
export { RULES, decide } from "./decide.js";
export { applyAutoReview, type AutoReviewVerdict } from "./auto-review.js";
export {
  DECLINE_BACKOFF,
  LEARN_THRESHOLD,
  LEARN_WINDOW,
  learningOffer,
  type ApprovalEvent,
  type LearningInput,
  type LearningOffer,
  type LearningReason,
} from "./learning.js";
