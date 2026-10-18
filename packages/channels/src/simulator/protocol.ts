/**
 * Wire protocol between the WhatsApp simulator (`apps/wa-sim`) and a bot logged in as the Otie
 * account. JSON text frames over one WebSocket at `/bot`. Documented in `apps/wa-sim/PROTOCOL.md`;
 * bump `SIM_PROTOCOL_VERSION` on any breaking change.
 */
export const SIM_PROTOCOL_VERSION = 1;

/** Close codes the server uses; the adapter treats 4401 and 4409 as terminal. */
export const SIM_CLOSE = {
  unauthorized: 4401,
  /** Another bot connection logged in as Otie (mirrors WhatsApp's connectionReplaced). */
  replaced: 4409,
  badVersion: 4426,
} as const;

export type SimMediaKind = "image" | "audio" | "video" | "document" | "sticker";

export interface SimPersonRef {
  id: string;
  /** E.164 in the unassigned +999 range; never a real number. */
  phone: string;
  name: string;
}

export interface SimMediaInfo {
  id: string;
  kind: SimMediaKind;
  mimeType: string;
  size: number;
  voice?: boolean;
  fileName?: string;
}

/** A message as the bot sees it: what Baileys would hand over after decryption. */
export interface SimBotMessage {
  id: string;
  chatId: string;
  chatKind: "direct" | "group";
  /** Group name, for groups. */
  chatName?: string;
  from: SimPersonRef;
  /** Mentions are written as "@<digits>" like WhatsApp does; `mentions` lists their phones. */
  text: string;
  mentions: string[];
  quoted?: { id: string; senderPhone: string };
  forwarded: boolean;
  /** With media, `text` is the caption (as in WhatsApp). */
  media: SimMediaInfo[];
  /** Epoch ms. */
  timestamp: number;
  /** True when the message arrived while the bot was offline and is being delivered on login. */
  offline?: boolean;
}

/** Someone reacted to a message in a chat Otie is in. An empty `emoji` removes their reaction. */
export interface SimBotReaction {
  /** The reaction's own id (each reaction or removal gets a new one). */
  id: string;
  chatId: string;
  chatKind: "direct" | "group";
  from: SimPersonRef;
  /** The reacted message and who sent it. */
  messageId: string;
  messageSenderPhone: string;
  emoji: string;
  /** Epoch ms. */
  timestamp: number;
}

/** A message was deleted for everyone by its sender. */
export interface SimBotDeletion {
  /** The delete's own id. */
  id: string;
  chatId: string;
  chatKind: "direct" | "group";
  from: SimPersonRef;
  messageId: string;
  timestamp: number;
}

export type SimMembershipAction = "created" | "added" | "removed" | "left";

export interface SimMembershipEvent {
  chatId: string;
  chatName: string;
  action: SimMembershipAction;
  /** Who did it (phone). For "left" this is the person who left. */
  actor: string;
  /** Who was added/removed/left (phones). */
  participants: string[];
  /** Members after the change (phones). */
  members: string[];
  timestamp: number;
}

export type SimDeliveryStatus = "sent" | "delivered" | "read";

export interface SimChatSummary {
  id: string;
  kind: "direct" | "group";
  name: string;
  members: string[];
}

// ── bot → server ─────────────────────────────────────────────────────────────

export type SimBotCommand =
  | { type: "hello"; protocol: number; token: string }
  | {
      type: "send";
      requestId: string;
      /** A chat id, or a phone for a direct chat (created if missing, like WhatsApp). */
      chatId?: string;
      to?: string;
      text: string;
      quotedId?: string;
      /** Phones mentioned; write them in the text as "@<digits>". */
      mentions?: string[];
    }
  | { type: "typing"; chatId: string; state: "composing" | "paused" }
  | { type: "presence"; state: "available" | "unavailable" }
  | { type: "read"; chatId: string; messageIds: string[] }
  | { type: "media.get"; requestId: string; mediaId: string }
  | { type: "group.leave"; requestId: string; chatId: string }
  | {
      type: "react";
      requestId: string;
      /** A chat id, or a phone for a direct chat (like `send`). */
      chatId?: string;
      to?: string;
      messageId: string;
      /** One emoji; "" removes Otie's reaction. */
      emoji: string;
    };

// ── server → bot ─────────────────────────────────────────────────────────────

export type SimBotEvent =
  | { type: "welcome"; protocol: number; self: SimPersonRef; chats: SimChatSummary[] }
  | { type: "message"; message: SimBotMessage }
  | { type: "reaction"; reaction: SimBotReaction }
  /** The sender edited `message.id`; `message` is the message as it is now. `editId` is unique per edit. */
  | { type: "edited"; editId: string; message: SimBotMessage }
  | { type: "deleted"; deletion: SimBotDeletion }
  | { type: "membership"; event: SimMembershipEvent }
  | {
      type: "receipt";
      chatId: string;
      messageId: string;
      by: string;
      status: SimDeliveryStatus;
    }
  | { type: "ack"; requestId: string; messageId?: string; chatId?: string }
  | { type: "media"; requestId: string; mimeType: string; dataBase64: string }
  | { type: "error"; requestId?: string; code: string; message: string };
