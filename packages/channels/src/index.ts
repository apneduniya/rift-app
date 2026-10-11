export { e164ToJid, jidToE164, toE164 } from "./phone.js";
export { OutboundPacer, type PacerOptions, withinProactiveCap } from "./rate-limit.js";
export { parseChoiceReply, renderWhatsApp } from "./render.js";
export {
  type GroupFacts,
  mayMessage,
  mayPostInGroup,
  type ReplyFirstFacts,
  type SendDecision,
} from "./reply-first.js";
export type {
  ChannelAdapter,
  ChannelKind,
  Choice,
  DeliveryStatus,
  InboundEvent,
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
  type KeyValueStore,
  type StoredAuthState,
} from "./whatsapp/auth-store.js";
export { ReplyFirstViolation, WhatsAppNotConnected } from "./whatsapp/errors.js";
export {
  type LidResolver,
  mediaHandle,
  type NormalizeContext,
  normalizeWAMessage,
  type SelfIdentity,
} from "./whatsapp/normalize.js";
export {
  type BackoffOptions,
  type ILogger as WhatsAppLogger,
  makeBaileysSocket,
  type SocketFactory,
  type SocketInit,
  type WhatsAppSocket,
} from "./whatsapp/socket.js";
