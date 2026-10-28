import type { Chat, Message, Person, Presence, TickStatus } from "../shared/model.js";
import { plainWhatsApp } from "../shared/whatsapp-text.js";
import type { SimView } from "./sim-client.js";

export const time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function dayLabel(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
}

export const listTime = (ms: number) =>
  dayLabel(ms) === "Today" ? time(ms) : new Date(ms).toLocaleDateString();

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /^\w/.test(w))
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

export function chatTitle(chat: Chat, me: string, view: SimView): string {
  if (chat.kind === "group") return chat.name;
  const other = chat.members.find((id) => id !== me);
  return (other && view.people[other]?.name) ?? "Unknown";
}

export const chatPeer = (chat: Chat, me: string, view: SimView): Person | undefined =>
  chat.kind === "direct" ? view.people[chat.members.find((id) => id !== me) ?? ""] : undefined;

const nameOf = (id: string, me: string, view: SimView) =>
  id === me ? "You" : (view.people[id]?.name ?? "Someone");

/** "Priya added Arjun and Otie", from the viewer's point of view. */
export function systemText(m: Message, me: string, view: SimView): string {
  const s = m.system;
  if (!s) return "";
  const actor = nameOf(s.actorId, me, view);
  const targets = s.targetIds.map((id) => nameOf(id, me, view));
  const list =
    targets.length > 1
      ? `${targets.slice(0, -1).join(", ")} and ${targets.at(-1)}`
      : (targets[0] ?? "");
  switch (s.action) {
    case "created":
      return `${actor} created group "${s.name ?? ""}"`;
    case "added":
      return `${actor} added ${list}`;
    case "removed":
      return `${actor} removed ${list}`;
    case "left":
      return `${actor} left`;
    case "renamed":
      return `${actor} changed the group name to "${s.name ?? ""}"`;
  }
}

export function preview(m: Message | undefined, me: string, view: SimView): string {
  if (!m) return "";
  if (m.system) return systemText(m, me, view);
  if (m.deleted) return "This message was deleted";
  const media = m.media[0];
  const label = media
    ? media.voice
      ? "🎤 Voice message"
      : `📎 ${media.fileName ?? media.kind}`
    : "";
  return m.text ? plainWhatsApp(m.text) : label;
}

/** Ticks for a message I sent: the lowest status across recipients. */
export function aggregateTick(m: Message): TickStatus {
  const all = Object.values(m.status);
  if (all.length === 0) return "sent";
  if (all.every((s) => s === "read")) return "read";
  if (all.every((s) => s !== "sent")) return "delivered";
  return "sent";
}

export function presenceText(p: Presence | undefined): string {
  if (p?.online) return "online";
  if (p?.lastSeen) return `last seen ${dayLabel(p.lastSeen).toLowerCase()} at ${time(p.lastSeen)}`;
  return "";
}
