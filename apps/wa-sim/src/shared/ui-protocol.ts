/** Browser UI ↔ simulator server, JSON over the `/ui` WebSocket. Internal; not for bots. */
import type { Chat, Message, Person, Presence } from "./model.js";

export type UiCommand =
  | { type: "act"; personId: string }
  | { type: "person.create"; requestId: string; name: string }
  | { type: "person.rename"; id: string; name: string }
  | { type: "chat.direct"; requestId: string; withId: string }
  | { type: "group.create"; requestId: string; name: string; memberIds: string[] }
  | { type: "group.add"; chatId: string; personIds: string[] }
  | { type: "group.remove"; chatId: string; personId: string }
  | { type: "group.leave"; chatId: string }
  | { type: "group.rename"; chatId: string; name: string }
  | {
      type: "send";
      chatId: string;
      text: string;
      quotedId?: string;
      mentionIds?: string[];
      /** Ids returned by POST /api/media. */
      mediaIds?: string[];
    }
  | { type: "forward"; messageId: string; chatIds: string[] }
  | { type: "delete"; messageId: string }
  /** "" removes the acting person's reaction. */
  | { type: "react"; messageId: string; emoji: string }
  | { type: "edit"; messageId: string; text: string }
  | { type: "typing"; chatId: string; state: "composing" | "paused" }
  | { type: "read"; chatId: string };

export type UiEvent =
  | {
      type: "snapshot";
      people: Person[];
      chats: Chat[];
      messages: Message[];
      presence: Record<string, Presence>;
      riftId: string;
    }
  | { type: "person"; person: Person }
  | { type: "chat"; chat: Chat }
  | { type: "message"; message: Message }
  | { type: "presence"; personId: string; presence: Presence }
  | { type: "typing"; chatId: string; personId: string; state: "composing" | "paused" }
  | { type: "result"; requestId: string; id: string }
  | { type: "error"; message: string };
