import { reactionText, receivedEmoji } from "../emoji.js";
import type { InboundEvent, MediaRef } from "../types.js";
import type { SimBotDeletion, SimBotMessage, SimBotReaction, SimPersonRef } from "./protocol.js";

export interface SimNormalizeContext {
  shard: number;
  /** Otie's own account in the simulator (from the `welcome` frame). */
  self: SimPersonRef;
}

/**
 * The simulator only uses the unassigned +999 country code, which libphonenumber rightly rejects,
 * so numbers are checked for E.164 shape only and passed through unchanged.
 */
const E164 = /^\+\d{6,15}$/;

/** Opaque media handle; the adapter maps it back to the simulator's media id for download. */
export const simMediaHandle = (mediaId: string): string => `sim-media:${mediaId}`;

const CAPTIONED = new Set<MediaRef["kind"]>(["image", "video", "document"]);

/**
 * Simulator message → the same `InboundEvent` the Baileys adapter produces, or null when Otie
 * should ignore it (its own messages, malformed senders, empty messages). Direct messages are
 * always addressed to Otie; in groups only when Otie is @-mentioned or one of its messages is
 * quoted (ADR-0002 §7).
 */
export function normalizeSimMessage(
  msg: SimBotMessage,
  ctx: SimNormalizeContext,
): InboundEvent | null {
  if (msg.from.phone === ctx.self.phone || msg.from.id === ctx.self.id) return null;
  if (!E164.test(msg.from.phone)) return null;
  if (msg.text === "" && msg.media.length === 0) return null;

  const media: MediaRef[] = msg.media.map((m) => {
    const ref: MediaRef = { kind: m.kind, mimeType: m.mimeType, handle: simMediaHandle(m.id) };
    if (msg.text && CAPTIONED.has(m.kind)) ref.caption = msg.text;
    if (m.kind === "audio" && m.voice) ref.voice = true;
    if (m.size > 0) ref.bytes = m.size;
    if (m.fileName) ref.fileName = m.fileName.slice(0, 200);
    return ref;
  });

  const group = msg.chatKind === "group";
  const mentioned = msg.mentions.includes(ctx.self.phone);
  const quotesRift = msg.quoted?.senderPhone === ctx.self.phone;
  const event: InboundEvent = {
    channel: "whatsapp",
    shard: ctx.shard,
    messageId: msg.id,
    from: msg.from.phone,
    fromKind: "phone",
    addressedToRift: group ? mentioned || quotesRift : true,
    text: msg.text,
    media,
    forwarded: msg.forwarded,
    receivedAt: new Date(msg.timestamp),
  };
  if (group) event.groupId = msg.chatId;
  if (msg.quoted) event.replyToMessageId = msg.quoted.id;
  return event;
}

const fromSelf = (from: SimPersonRef, ctx: SimNormalizeContext) =>
  from.phone === ctx.self.phone || from.id === ctx.self.id;

function base(
  x: { id: string; chatId: string; chatKind: "direct" | "group"; from: SimPersonRef },
  timestamp: number,
  ctx: SimNormalizeContext,
): InboundEvent {
  const event: InboundEvent = {
    channel: "whatsapp",
    shard: ctx.shard,
    messageId: x.id,
    from: x.from.phone,
    fromKind: "phone",
    addressedToRift: x.chatKind === "direct",
    text: "",
    media: [],
    forwarded: false,
    receivedAt: new Date(timestamp),
  };
  if (x.chatKind === "group") event.groupId = x.chatId;
  return event;
}

/**
 * A reaction, like the Baileys adapter: private chats only, addressed to Otie when it reacts to
 * Otie's message; removals and anything that isn't one emoji are dropped.
 */
export function normalizeSimReaction(
  r: SimBotReaction,
  ctx: SimNormalizeContext,
): InboundEvent | null {
  const emoji = receivedEmoji(r.emoji);
  if (!emoji || r.chatKind === "group" || fromSelf(r.from, ctx) || !E164.test(r.from.phone)) {
    return null;
  }
  return {
    ...base(r, r.timestamp, ctx),
    addressedToRift: r.messageSenderPhone === ctx.self.phone,
    text: reactionText(emoji),
    replyToMessageId: r.messageId,
    reaction: { emoji },
  };
}

/** An edit: the message's new text, as a revision of it. */
export function normalizeSimEdit(
  editId: string,
  msg: SimBotMessage,
  ctx: SimNormalizeContext,
): InboundEvent | null {
  if (fromSelf(msg.from, ctx) || !E164.test(msg.from.phone) || msg.text === "") return null;
  const group = msg.chatKind === "group";
  return {
    ...base({ ...msg, id: editId }, msg.timestamp, ctx),
    addressedToRift: group ? msg.mentions.includes(ctx.self.phone) : true,
    text: msg.text,
    revision: { kind: "edit", target: msg.id },
  };
}

/** A delete for everyone. */
export function normalizeSimDelete(
  d: SimBotDeletion,
  ctx: SimNormalizeContext,
): InboundEvent | null {
  if (fromSelf(d.from, ctx) || !E164.test(d.from.phone)) return null;
  return { ...base(d, d.timestamp, ctx), revision: { kind: "delete", target: d.messageId } };
}
