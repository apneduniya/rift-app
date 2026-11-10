export { type BackoffOptions, backoffDelay, DEFAULT_BACKOFF } from "./backoff.js";
export { DEMO_MENU, DemoBot, type DemoBotChannel, type DemoBotOptions } from "./demo-bot.js";
export { isSingleEmoji, reactionText, receivedEmoji, SINGLE_EMOJI } from "./emoji.js";
export { ReplyFirstViolation, WhatsAppNotConnected } from "./errors.js";
export {
  type CanMessage,
  OutboundGate,
  type OutboundGateOptions,
  PRESENCE_CHECK_TTL_MS,
  PresenceGate,
  type WireSend,
} from "./outbound.js";
export { e164ToJid, jidToE164, timeZoneForNumber, toE164 } from "./phone.js";
export { OutboundPacer, type PacerOptions, withinProactiveCap } from "./rate-limit.js";
export { parseChoiceReply, renderWhatsApp } from "./render.js";
export {
  type GroupFacts,
  mayMessage,
  mayPostInGroup,
  type ReplyFirstFacts,
  type SendDecision,
} from "./reply-first.js";
export {
  SimulatorAdapter,
  type SimulatorAdapterOptions,
  type SimulatorConnectionState,
} from "./simulator/adapter.js";
export {
  normalizeSimDelete,
  normalizeSimEdit,
  normalizeSimMessage,
  normalizeSimReaction,
  type SimNormalizeContext,
  simMediaHandle,
} from "./simulator/normalize.js";
export * from "./simulator/protocol.js";
export type {
  ChannelAdapter,
  ChannelKind,
  Choice,
  DeliveryStatus,
  InboundEvent,
  MembershipEvent,
  MediaRef,
  OutboundMessage,
  SendTarget,
} from "./types.js";
export {
  BaileysAdapter,
  type BaileysAdapterOptions,
  type WhatsAppConnectionState,
} from "./whatsapp/adapter.js";
export {
  createAuthState,
  InMemoryKeyValueStore,
  isPaired,
  type KeyValueStore,
  type StoredAuthState,
} from "./whatsapp/auth-store.js";
export {
  type DropReason,
  type InboundPolicy,
  OPEN_POLICY,
  postFilter,
  preFilter,
} from "./whatsapp/inbound-filter.js";
export {
  isRevoke,
  type LidResolver,
  mediaHandle,
  type NormalizeContext,
  normalizeWAMessage,
  type SelfIdentity,
} from "./whatsapp/normalize.js";
export {
  type CloseAction,
  classifyClose,
  disconnectCode,
  type ILogger as WhatsAppLogger,
  makeBaileysSocket,
  type SocketFactory,
  type SocketInit,
  type WhatsAppSocket,
} from "./whatsapp/socket.js";
export {
  makeReadOnlyBaileysSocket,
  type OwnWaContent,
  ownWaContent,
  READ_ONLY_MEMBERS,
  type ReadOnlyMessage,
  type ReadOnlySocketFactory,
  type ReadOnlyWhatsAppSocket,
  readOnlyView,
} from "./whatsapp/read-only.js";
