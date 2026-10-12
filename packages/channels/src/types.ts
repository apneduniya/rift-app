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
  /** Leave a group (Rift was not confirmed, or was asked to leave). */
  leaveGroup?(groupId: string): Promise<void>;
  /** Show "typing…" to someone who just messaged Rift, while their turn runs. Best effort. */
  typing?(target: SendTarget): Promise<void>;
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
