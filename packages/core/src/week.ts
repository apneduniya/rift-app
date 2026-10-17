import { addDays, localDate, toUtc } from "./time.js";

/**
 * Family Week's derived view (ADR-0022), as pure functions over stored items: shared by the page,
 * the model's summary tool and tests, so "clash" means the same everywhere. No I/O.
 */

export type WeekRole = "admin" | "co_admin" | "child" | "child_profile";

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
