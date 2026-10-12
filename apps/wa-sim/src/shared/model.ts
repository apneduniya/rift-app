/** Simulator data model, shared by the server and the browser UI. Plain JSON, persisted as is. */

export type MediaKind = "image" | "audio" | "video" | "document" | "sticker";
export type TickStatus = "sent" | "delivered" | "read";

export interface Person {
  id: string;
  name: string;
  /** E.164 in the unassigned +999 country code; never a real number. */
  phone: string;
  /** Avatar colour, CSS hex. */
  color: string;
  /** The Rift bot account. Only the bot connection acts as it. */
  isRift?: boolean;
  createdAt: number;
}

export interface Membership {
  joinedAt: number;
  /** Null for the creator. */
  addedBy: string | null;
}

export interface Chat {
  id: string;
  kind: "direct" | "group";
  /** Groups only. */
  name: string;
  members: string[];
  admins: string[];
  /** Current members' join facts. */
  joined: Record<string, Membership>;
  /** People who left or were removed; they keep the history but cannot send. */
  former: string[];
  createdBy: string;
  createdAt: number;
}

export interface MediaMeta {
  id: string;
  kind: MediaKind;
  mimeType: string;
  size: number;
  fileName?: string;
  /** Voice note (audio recorded in the app). */
  voice?: boolean;
}

export type SystemAction = "created" | "added" | "removed" | "left" | "renamed";

export interface SystemInfo {
  action: SystemAction;
  actorId: string;
  targetIds: string[];
  /** New name for "renamed", group name for "created". */
  name?: string;
}

export interface Message {
  id: string;
  chatId: string;
  senderId: string;
  /** As displayed; mentions appear as "@Name". */
  text: string;
  mentions: string[];
  quotedId?: string;
  forwarded: boolean;
  media: MediaMeta[];
  at: number;
  /** Per recipient (everyone in the chat except the sender when it was sent). */
  status: Record<string, TickStatus>;
  /** Emoji reactions, one per person (person id → emoji), like WhatsApp. */
  reactions?: Record<string, string>;
  /** Last edit by its sender (epoch ms); shown as "Edited". */
  editedAt?: number;
  deleted?: boolean;
  system?: SystemInfo;
  /** Rift wrote first to someone who never wrote to it: a reply-first violation (ADR-0002 §3). */
  riftFirstContact?: boolean;
}

/** The reactions offered in the picker, as in WhatsApp. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

export interface Presence {
  online: boolean;
  lastSeen?: number;
}

export interface SimData {
  version: 1;
  people: Person[];
  chats: Chat[];
  messages: Message[];
  media: MediaMeta[];
}
