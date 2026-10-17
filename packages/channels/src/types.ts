/** Channels Rift talks on (ADR-0002). v1 is WhatsApp only. */
export type ChannelKind = "whatsapp" | "web" | "telegram";

export interface MediaRef {
  kind: "image" | "audio" | "video" | "document" | "sticker";
  mimeType: string;
  /** Opaque handle the adapter can download later; media is fetched only for known users. */
  handle: string;
  caption?: string;
  /** Voice notes are audio with `voice: true`. */
  voice?: boolean;
  /**
   * What the sender's app says about the file, for limits checked before any download (ADR-0014).
   * Client-supplied, so the box checks the real file again.
   */
  bytes?: number;
  /** Audio and video length in seconds. */
  seconds?: number;
  /** Document page count (PDFs). */
  pages?: number;
  /** The document's file name as sent; shown to the model only, never used as a path. */
  fileName?: string;
}

/** One inbound message, normalised so nothing outside `packages/channels` sees Baileys types. */
export interface InboundEvent {
  channel: ChannelKind;
  /** Which Rift number received it (ADR-0002 §4 `shard`). */
  shard: number;
  messageId: string;
  /**
   * Sender, E.164 for WhatsApp. When WhatsApp only gave a LID (`…@lid`) that could not be mapped to
   * a phone number, this is the LID and `fromKind` is `"lid"`: treat the sender as unknown.
   */
  from: string;
  /** How `from` is expressed. Absent means `"phone"` (older adapters). */
  fromKind?: "phone" | "lid";
  /** Present for group messages: the group's id on the channel. */
  groupId?: string;
  /** True for direct messages, and in groups when Rift was @-mentioned or its message was quoted. */
  addressedToRift: boolean;
  text: string;
  media: MediaRef[];
  replyToMessageId?: string;
  forwarded: boolean;
  receivedAt: Date;
  /**
   * An emoji reaction rather than a message: `text` is "[reacted 👍]" and `replyToMessageId` is the
   * reacted message. Removing a reaction is not reported. Only from private chats.
   */
  reaction?: { emoji: string };
  /**
   * This event changes the earlier message `target` instead of adding one (`messageId` is the
   * change's own id). An edit carries the new `text`; a delete ("delete for everyone") has none.
   */
  revision?: { kind: "edit" | "delete"; target: string };
}

/** A numbered choice; rendered as "1 Yes" with buttons only as an enhancement (ADR-0002 §6). */
export interface Choice {
  id: string;
  label: string;
}

/** What `send_to_user` produces; each channel renders it its own way. */
export interface OutboundMessage {
  text: string;
  choices?: Choice[];
  /** Allow picking several choices ("1 3", "all", "none"). */
  multiSelect?: boolean;
  /** A short last line after any choices, e.g. memory receipts ("Saved: …"). */
  footer?: string;
  /** Channel message id to quote (a WhatsApp reply); dropped if the channel can't find it. */
  replyTo?: string;
  /** Send an emoji reaction to `messageId` instead of a message; `text` is then empty. */
  reaction?: { emoji: string; messageId: string };
}

export interface SendTarget {
  channel: ChannelKind;
  shard: number;
  to: string;
  groupId?: string;
}

export type DeliveryStatus = "queued" | "sent" | "delivered" | "read" | "failed";

/** Every channel implements this; the worker never imports a channel library directly. */
export interface ChannelAdapter {
  readonly kind: ChannelKind;
  start(onInbound: (event: InboundEvent) => Promise<void>): Promise<void>;
  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
  ): Promise<{ messageId: string }>;
  stop(): Promise<void>;
  /**
   * The file behind an inbound `MediaRef.handle`, while the adapter still has it (Baileys keeps
   * the last few hundred messages; WhatsApp's media links expire within minutes). Only for known
   * users' messages (ADR-0014).
   */
  downloadMedia?(handle: string): Promise<Buffer>;
  /** Leave a group (Rift was not confirmed, or was asked to leave). */
  leaveGroup?(groupId: string): Promise<void>;
  /**
   * Show "typing…" (`composing`, the default) to someone who just messaged Rift, while their turn
   * runs, or clear it (`paused`) when no reply is coming. Best effort.
   */
  typing?(target: SendTarget, state?: "composing" | "paused"): Promise<void>;
  /**
   * Blue ticks for inbound messages in this chat (ids from `InboundEvent.messageId`). A no-op unless
   * the adapter was built to send read receipts. The gateway decides when (ADR-0002 as built).
   */
  markRead?(target: SendTarget, messageIds: string[]): Promise<void>;
  /**
   * Can `send` reach the channel right now? The gateway drains the outbox only while this is true,
   * so queued messages stay queued through a reconnect or while unpaired. Absent = always.
   */
  isConnected?(): boolean;
}

/**
 * A group membership change, normalised across channels (ADR-0002 §7). Numbers are E.164 and
 * `members` excludes nobody: the gateway removes Rift itself.
 */
export interface MembershipEvent {
  channel: ChannelKind;
  shard: number;
  groupId: string;
  groupName: string | null;
  action: "created" | "added" | "removed" | "left";
  actor: string;
  participants: string[];
  members: string[];
  at: Date;
}
