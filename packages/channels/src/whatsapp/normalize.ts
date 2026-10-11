import {
  areJidsSameUser,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  normalizeMessageContent,
  type proto,
  toNumber,
  type WAMessage,
} from "baileys";
import { jidToE164 } from "../phone.js";
import type { InboundEvent, MediaRef } from "../types.js";

/** Rift's own identity on this number; both forms, because mentions may use either. */
export interface SelfIdentity {
  /** Phone-number JID, e.g. "6581234567@s.whatsapp.net" (device suffix allowed). */
  pn?: string;
  /** LID JID, e.g. "123456789@lid". Known only after the socket connects. */
  lid?: string;
}

/** LID JID → E.164, or null if unknown. The adapter defaults this to Baileys' LID mapping store. */
export type LidResolver = (lid: string) => Promise<string | null>;

export interface NormalizeContext {
  shard: number;
  self: SelfIdentity;
  resolveLid: LidResolver;
  /** Used only when the message has no timestamp. */
  now?: () => Date;
}

/** Opaque media handle; the adapter maps it back to the message for download (ADR-0014 §1). */
export const mediaHandle = (messageId: string): string => `wa-media:${messageId}`;

type Content = proto.IMessage;
type MediaKind = MediaRef["kind"];

const MEDIA_FIELDS = [
  ["imageMessage", "image"],
  ["videoMessage", "video"],
  ["audioMessage", "audio"],
  ["documentMessage", "document"],
  ["stickerMessage", "sticker"],
] as const satisfies readonly (readonly [keyof Content, MediaKind])[];

/** Messages that carry no user content for Rift (receipts, edits, deletes, reactions, polls…). */
const IGNORED_FIELDS = [
  "protocolMessage",
  "reactionMessage",
  "encReactionMessage",
  "pollUpdateMessage",
  "keepInChatMessage",
  "pinInChatMessage",
] as const satisfies readonly (keyof Content)[];

/** First non-empty text; `||` because decoded protos may carry "" rather than null. */
function textOf(content: Content): string {
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    ""
  );
}

function contextInfoOf(content: Content): proto.IContextInfo | undefined {
  const holders = [
    content.extendedTextMessage,
    content.imageMessage,
    content.videoMessage,
    content.audioMessage,
    content.documentMessage,
    content.stickerMessage,
  ];
  for (const h of holders) if (h?.contextInfo) return h.contextInfo;
  return undefined;
}

function mediaOf(content: Content, messageId: string): MediaRef[] {
  const media: MediaRef[] = [];
  for (const [field, kind] of MEDIA_FIELDS) {
    const m = content[field];
    if (!m) continue;
    const ref: MediaRef = {
      kind,
      mimeType: m.mimetype ?? "application/octet-stream",
      handle: mediaHandle(messageId),
    };
    if ("caption" in m && m.caption) ref.caption = m.caption;
    if (kind === "audio" && "ptt" in m && m.ptt) ref.voice = true;
    media.push(ref);
  }
  return media;
}

function isSelf(jid: string | null | undefined, self: SelfIdentity): boolean {
  if (!jid) return false;
  return areJidsSameUser(jid, self.pn) || areJidsSameUser(jid, self.lid);
}

async function resolveSender(
  sender: string,
  alt: string | undefined,
  resolveLid: LidResolver,
): Promise<{ from: string; fromKind: "phone" | "lid" } | null> {
  const user = jidNormalizedUser(sender);
  if (isPnUser(user)) {
    const e164 = jidToE164(user);
    return e164 ? { from: e164, fromKind: "phone" } : null;
  }
  if (!isLidUser(user)) return null;
  // v7: the stanza's PN for a LID sender arrives as key.remoteJidAlt / key.participantAlt.
  const altE164 = alt && isPnUser(alt) ? jidToE164(jidNormalizedUser(alt)) : null;
  if (altE164) return { from: altE164, fromKind: "phone" };
  const mapped = await resolveLid(user);
  if (mapped) return { from: mapped, fromKind: "phone" };
  return { from: user, fromKind: "lid" };
}

/**
 * Baileys message → channel-neutral event, or null when Rift should ignore it: its own messages,
 * status/broadcast/newsletter traffic, system stubs, protocol messages, reactions and anything with
 * neither text nor media. Media is referenced, never downloaded, here.
 */
export async function normalizeWAMessage(
  msg: WAMessage,
  ctx: NormalizeContext,
): Promise<InboundEvent | null> {
  const { key } = msg;
  const chat = key.remoteJid;
  const messageId = key.id;
  if (!chat || !messageId || key.fromMe) return null;
  if (isJidBroadcast(chat) || isJidNewsletter(chat)) return null; // includes status@broadcast
  if (msg.messageStubType) return null;

  const content = normalizeMessageContent(msg.message);
  if (!content) return null;
  if (IGNORED_FIELDS.some((f) => content[f])) return null;

  const text = textOf(content);
  const media = mediaOf(content, messageId);
  if (text === "" && media.length === 0) return null;

  const group = isJidGroup(chat) === true;
  const sender = group ? key.participant : chat;
  if (!sender) return null;
  const alt = (group ? key.participantAlt : key.remoteJidAlt) ?? undefined;
  const who = await resolveSender(sender, alt, ctx.resolveLid);
  if (!who) return null;

  const info = contextInfoOf(content);
  const mentioned = (info?.mentionedJid ?? []).some((j) => isSelf(j, ctx.self));
  const quotesRift = Boolean(info?.stanzaId) && isSelf(info?.participant, ctx.self);
  const ts = toNumber(msg.messageTimestamp);

  const event: InboundEvent = {
    channel: "whatsapp",
    shard: ctx.shard,
    messageId,
    from: who.from,
    fromKind: who.fromKind,
    addressedToRift: group ? mentioned || quotesRift : true,
    text,
    media,
    forwarded: info?.isForwarded === true,
    receivedAt: ts > 0 ? new Date(ts * 1000) : (ctx.now?.() ?? new Date()),
  };
  if (group) event.groupId = chat;
  if (info?.stanzaId) event.replyToMessageId = info.stanzaId;
  return event;
}
