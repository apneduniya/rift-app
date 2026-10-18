export {
  type Detection,
  detectSecrets,
  luhn,
  nricValid,
  type SecretHit,
  type SecretKind,
} from "./detect.js";
export {
  isPlatformId,
  mapOrigins,
  type Platform,
  PLATFORM_IDS,
  type PlatformId,
  PLATFORMS,
  portalOrigin,
} from "./platforms.js";
export {
  type FillResponse,
  FillResponseSchema,
  type PortalItem,
  PortalItemSchema,
  type ReaderId,
  type StartTask,
  StartTaskSchema,
  type TaskError,
  TaskErrorSchema,
  type TaskStatus,
  TaskStatusSchema,
} from "./protocol.js";
export { SecretLeak, SecretRedactor } from "./redact.js";
export {
  type CheckClaims,
  CHECK_TOKEN_TTL_SECONDS,
  signCheckToken,
  verifyCheckToken,
  type FormClaims,
  FormClaimsSchema,
  FORM_TOKEN_TTL_SECONDS,
  RETURN_PATHS,
  signFormToken,
  signTaskToken,
  type TaskClaims,
  TASK_TOKEN_TTL_SECONDS,
  usernameHint,
  verifyFormToken,
  verifyTaskToken,
} from "./tokens.js";
