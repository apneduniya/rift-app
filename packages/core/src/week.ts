import { addDays, localDate, toUtc } from "./time.js";

/**
 * Family Week's derived view (ADR-0022), as pure functions over stored items: shared by the page,
 * the model's summary tool and tests, so "clash" means the same everywhere. No I/O.
 */

export type WeekRole = "admin" | "co_admin" | "adult" | "child" | "child_profile";

export interface WeekMember {
  id: string;
  name: string;
  role: WeekRole;
  colour: string | null;
}

/** The fields the derived view needs from a stored item (as `weekItems` returns them). */
export interface WeekEntry {
  id: string;
  ownerMemberId: string;
  title: string | null;
  busy: boolean;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  removedAt: Date | null;
}

export interface WeekFlag {
  /**
   * `clash`: two timed items of the same owner overlap. `pickup_gap`: a pickup or drop-off has
   * nobody free to do it: its owner has something else then, or its owner is a child.
   */
  kind: "clash" | "pickup_gap";
  memberId: string;
  itemIds: string[];
}

const PICKUP = /\b(pick[\s-]?ups?|drop[\s-]?offs?|collect(?:ion)?|school run)\b/i;

/** A pickup or drop-off, from its (visible) title. Busy blocks never are. */
export const isPickup = (title: string | null): boolean => title !== null && PICKUP.test(title);

const live = <T extends WeekEntry>(items: readonly T[]): T[] =>
  items.filter((i) => i.removedAt === null);
const overlaps = (a: WeekEntry, b: WeekEntry) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;
const timed = (i: WeekEntry) => !i.allDay && i.endsAt > i.startsAt;

/** Clashes and pickup gaps (definitions "for now", ADR-0022), in time order. */
export function weekFlags(items: readonly WeekEntry[], members: readonly WeekMember[]): WeekFlag[] {
  const role = new Map(members.map((m) => [m.id, m.role]));
  const list = live(items)
    .filter(timed)
    .toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const flags: WeekFlag[] = [];
  const inPair = new Set<string>();
  for (const [n, a] of list.entries()) {
    for (const b of list.slice(n + 1)) {
      if (b.startsAt >= a.endsAt) break;
      if (a.ownerMemberId !== b.ownerMemberId || !overlaps(a, b)) continue;
      const pickup = isPickup(a.title) || isPickup(b.title);
      flags.push({
        kind: pickup ? "pickup_gap" : "clash",
        memberId: a.ownerMemberId,
        itemIds: [a.id, b.id],
      });
      inPair.add(a.id).add(b.id);
    }
  }
  for (const i of list) {
    const r = role.get(i.ownerMemberId);
    if (isPickup(i.title) && (r === "child" || r === "child_profile") && !inPair.has(i.id))
      flags.push({ kind: "pickup_gap", memberId: i.ownerMemberId, itemIds: [i.id] });
  }
  return flags;
}

/** Parents with nothing on during an item (who could take it). */
export function freeParents(
  item: WeekEntry,
  items: readonly WeekEntry[],
  members: readonly WeekMember[],
): WeekMember[] {
  const busy = new Set(
    live(items)
      .filter((i) => i.id !== item.id && timed(i) && overlaps(i, item))
      .map((i) => i.ownerMemberId),
  );
  return members.filter(
    (m) =>
      (m.role === "admin" || m.role === "co_admin") &&
      m.id !== item.ownerMemberId &&
      !busy.has(m.id),
  );
}

/** Seven days from a viewer's today: dates and the instants they start and end. */
export function weekDays(
  now: Date,
  timeZone: string,
  days = 7,
): Array<{ date: string; start: Date; end: Date }> {
  const today = localDate(now, timeZone);
  return Array.from({ length: days }, (_, n) => {
    const date = addDays(today, n);
    const start = toUtc(`${date}T00:00`, timeZone) ?? new Date(`${date}T00:00:00Z`);
    const end = toUtc(`${addDays(date, 1)}T00:00`, timeZone) ?? new Date(start.getTime() + 864e5);
    return { date, start, end };
  });
}

/** "updated 5 min ago" for a page or an item. */
export function agoText(then: Date | null, now: Date): string {
  if (!then) return "not updated yet";
  const min = Math.max(0, Math.round((now.getTime() - then.getTime()) / 60_000));
  if (min < 1) return "updated just now";
  if (min < 60) return `updated ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `updated ${h} h ago`;
  const d = Math.round(h / 24);
  return `updated ${d} day${d === 1 ? "" : "s"} ago`;
}

/** Older than this, a page asks for fresh data when someone opens or asks about it. */
export const WEEK_STALE_MS = 15 * 60_000;

/**
 * Older than this, opening Family Week asks for fresh data: someone looking at it wants it
 * current, and the page updates itself when the read lands (a few seconds to a minute).
 */
export const WEEK_VIEW_STALE_MS = 3 * 60_000;

/** The toolkits Family Week reads. */
export const WEEK_CALENDAR_TOOLKITS: readonly string[] = ["googlecalendar", "outlook"];

const dayLabel = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  }).format(d);
const timeLabel = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone })
    .format(d)
    .replace(":00", "");

export function whenText(
  i: { startsAt: Date; endsAt: Date; allDay: boolean },
  timeZone: string,
): string {
  const day = dayLabel(i.startsAt, timeZone);
  return i.allDay
    ? `${day}, all day`
    : `${day}, ${timeLabel(i.startsAt, timeZone)} to ${timeLabel(i.endsAt, timeZone)}`;
}

/** The ask in the other person's chat (Family Week handover). Its text is how the gateway knows a short "yes" is for it. */
export const HANDOVER_ASK = "Can you take it?";

export function handoverAskMessage(asker: string, owner: string, title: string, when: string) {
  const whose = asker === owner ? "" : ` (${owner}'s)`;
  return {
    text: `${asker} asks: “${title}”${whose}, ${when}. ${HANDOVER_ASK}`,
    choices: [
      { id: "take", label: "Take it" },
      { id: "not-now", label: "Not now" },
    ],
  };
}

/** "I'll take it": the ask in the current owner's chat. Its text marks a short "yes" as for it. */
export const HANDOVER_TAKE_ASK = "Can they have it?";

/**
 * "I'll take it". `offYours`: the event is on the owner's own calendar, so the ask says it moves
 * off it: their yes ("Give it") is then their consent for that removal too (ADR-0022 as built).
 */
export function handoverTakeMessage(asker: string, title: string, when: string, offYours = false) {
  const move = offYours ? " If you say yes, it moves from your calendar to theirs." : "";
  return {
    text: `${asker} would like to take “${title}”, ${when}, from you.${move} ${HANDOVER_TAKE_ASK}`,
    choices: [
      { id: "give", label: "Give it" },
      { id: "keep", label: "Keep it" },
    ],
  };
}

const firstOr = (name: string | null, fallback: string) => name?.trim().split(/\s+/)[0] || fallback;

/**
 * An answer to an open ask: what the asker is told in their own chat (`told`) and what the person
 * who answered sees (`reply`), the same words as the gateway's answer in chat. Names are full
 * names or null; `take`: the person answering is the owner, asked "Can they have it?".
 */
export function handoverAnswerMessages(
  ask: {
    title: string | null;
    startsAt: Date;
    endsAt: Date;
    allDay: boolean;
    fromName: string | null;
    askerName: string | null;
    toName: string | null;
    take: boolean;
  },
  yes: boolean,
  timeZone: string,
): { told: string; reply: string } {
  const to = firstOr(ask.toName, "They");
  const asker = firstOr(ask.askerName, "them");
  const owner = firstOr(ask.fromName, asker);
  const title = ask.title ?? "it";
  const when = whenText(ask, timeZone);
  if (ask.take)
    return yes
      ? {
          told: `${owner} gave you “${title}” (${when}). It's in your colour on Family Week now.`,
          reply: `Done. “${title}” is ${to}'s now, in ${to}'s colour on Family Week. I told ${to}.`,
        }
      : {
          told: `${owner} is keeping “${title}” (${when}).`,
          reply: `Okay, it stays yours. I told ${to}.`,
        };
  return yes
    ? {
        told: `${to} took “${title}” (${when}). It's in ${to}'s colour on Family Week now.`,
        reply: `Done. “${title}” is yours now, in your colour on Family Week. I told ${asker}.`,
      }
    : {
        told: `${to} can't take “${title}” (${when}). It stays with ${owner}.`,
        reply: `Okay. I told ${asker} you can't take it.`,
      };
}

/**
 * The family member colours (ADR-0021) as the portal's text shades (`--color-member-*-text` in
 * apps/web/app/globals.css, checked by a test there). Used to pick the nearest calendar colour.
 * The Otie UI restyled the fills (ADR-0011 amendment) but kept these, so every member keeps a
 * distinct Google colour and Outlook preset.
 */
export const MEMBER_COLOUR_HEX = {
  cinnamon: "#9a5f35",
  sage: "#5d6b45",
  coral: "#b8513a",
  plum: "#6d4a7a",
  sky: "#2f6690",
  teal: "#23706b",
  gold: "#8a6a12",
  rose: "#a3415f",
} as const;
export type MemberColourName = keyof typeof MEMBER_COLOUR_HEX;

/**
 * "Make private" (Adarsh, 2026-10-22): the one line the previous owner gets in their own chat, so
 * an item they handed over doesn't quietly turn into "busy" on their page. Names are full names
 * or null.
 */
export function madePrivateMessage(
  item: { title: string | null; startsAt: Date; endsAt: Date; allDay: boolean },
  makerName: string | null,
  timeZone: string,
): string {
  const who = firstOr(makerName, "Someone");
  const title = item.title ?? "an event";
  return `${who} made “${title}” (${whenText(item, timeZone)}) private. It's no longer a family item, so Family Week shows it the way ${who}'s calendar is shared.`;
}
