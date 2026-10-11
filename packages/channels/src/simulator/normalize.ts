import type { InboundEvent, MediaRef } from "../types.js";
import type { SimBotMessage, SimPersonRef } from "./protocol.js";

export interface SimNormalizeContext {
  shard: number;
  /** Rift's own account in the simulator (from the `welcome` frame). */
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
 * Simulator message → the same `InboundEvent` the Baileys adapter produces, or null when Rift
 * should ignore it (its own messages, malformed senders, empty messages). Direct messages are
 * always addressed to Rift; in groups only when Rift is @-mentioned or one of its messages is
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
