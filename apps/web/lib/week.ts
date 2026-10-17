import {
  agoText,
  APP_TOOLKITS,
  freeParents,
  isPickup,
  WEEK_STALE_MS,
  type WeekMember,
  weekDays,
  weekFlags,
  whenText,
} from "@rift/core";
import {
  type Database,
  type MemberColour,
  myFamily,
  openWeek,
  requestWeekRefresh,
  schema,
  type WeekItemRow,
  weekItems,
  weekSources,
  weekState,
  withUser,
} from "@rift/db";
import { eq } from "drizzle-orm";

/**
 * Family Week (ADR-0022) as plain data for the page: read from the stored week through the
 * database's own checks (membership, per-item visibility), never from the apps. Opening it records
 * the view (the "changed since you last looked" strip) and asks for fresh data when it is older
 * than 15 minutes; the worker does the refresh.
 */
export interface WeekPerson {
  id: string;
  name: string;
  role: WeekMember["role"];
  colour: MemberColour | null;
  me: boolean;
}

export interface WeekCard {
  id: string;
  /** "Busy" for a busy/free account's block. */
  title: string;
  busy: boolean;
  time: string;
  allDay: boolean;
  owner: WeekPerson;
  /** The owner before a handover in the last 24 hours. */
  was: WeekPerson | null;
  /** Otie added it: where from ("Maya's voice note"). */
  otie: string | null;
  /** "Maya's Google Calendar". */
  source: string;
  /** "checked 3 min ago". */
  checked: string;
  stale: boolean;
  /**
   * "Give to …": the item is shared with the family and the viewer is its owner or a parent. Asks
   * the person in their own chat (a child profile is given it directly).
   */
  canGive: boolean;
  /** "I'll take it": shared, not the viewer's, and someone can be asked (or a parent decides). */
  canTake: boolean;
}

export interface WeekDay {
  date: string;
  label: string;
  today: boolean;
  cards: WeekCard[];
}

export interface WeekView {
  familyName: string | null;
  people: WeekPerson[];
  days: WeekDay[];
  flags: Array<{ kind: "clash" | "pickup_gap"; text: string; free: string[] }>;
  changes: string[];
  updated: string;
  refreshing: boolean;
  /** Sources whose last read failed: their items are the last snapshot. */
  notUpdated: string[];
}

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

const dayLabel = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone })
    .format(d)
    .replace(",", "");

const timeOf = (i: WeekItemRow, timeZone: string) =>
  i.allDay ? "All day" : (whenText(i, timeZone).split(", ")[1] ?? "");

/** Null when the person isn't in a family: the page is then private to them. */
export async function loadFamilyWeek(
  db: Database,
  userId: string,
  now: Date,
): Promise<WeekView | null> {
  return withUser(db, userId, async (tx) => {
    const family = await myFamily(tx);
    const me = family.find((m) => m.userId === userId);
    if (!me) return null;
    const [user] = await tx
      .select({ timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    const [home] = await tx
      .select({ name: schema.households.name })
      .from(schema.households)
      .limit(1);
    const zone = user?.timeZone ?? "Asia/Singapore";
    const days = weekDays(now, zone);
    const start = days[0]?.start ?? now;
    const end = days.at(-1)?.end ?? now;
    const all = await weekItems(tx, start, end);
    const previous = await openWeek(tx);
    const state = await weekState(tx);
    const sources = await weekSources(tx);
    const refreshing =
      !state.refreshedAt || now.getTime() - state.refreshedAt.getTime() > WEEK_STALE_MS;
    if (refreshing) await requestWeekRefresh(tx);

    const people: WeekPerson[] = family.map((m) => ({
      id: m.id,
      name: first(m.name),
      role: m.role,
      colour: m.colour,
      me: m.id === me.id,
    }));
    const byId = new Map(people.map((p) => [p.id, p]));
    const person = (id: string): WeekPerson =>
      byId.get(id) ?? { id, name: "Someone", role: "child", colour: null, me: false };
    const parent = me.role === "admin" || me.role === "co_admin";
    const live = all.filter((i) => i.removedAt === null);

    const card = (i: WeekItemRow): WeekCard => ({
      id: i.id,
      title: i.busy ? "Busy" : (i.title ?? ""),
      busy: i.busy,
      time: timeOf(i, zone),
      allDay: i.allDay,
      owner: person(i.ownerMemberId),
      was: i.previousOwnerMemberId ? person(i.previousOwnerMemberId) : null,
      otie: i.otieSource,
      source: `${person(i.sourceMemberId).name}'s ${APP_TOOLKITS[i.toolkit]?.name ?? "calendar"}`,
      checked: agoText(i.seenAt, now).replace("updated", "checked"),
      stale: i.stale,
      canGive: i.shared && (parent || i.ownerMemberId === me.id),
      canTake:
        i.shared &&
        i.ownerMemberId !== me.id &&
        (parent || person(i.ownerMemberId).role !== "child_profile"),
    });

    const members: WeekMember[] = people.map(({ id, name, role, colour }) => ({
      id,
      name,
      role,
      colour,
    }));
    const pairs = new Map(live.map((i) => [i.id, i]));
    const flags = weekFlags(live, members).map((f) => {
      const items = f.itemIds.flatMap((id) => pairs.get(id) ?? []);
      const target = items.find((i) => isPickup(i.title)) ?? items[0];
      const when = target ? whenText(target, zone) : "";
      const owner = person(f.memberId).name;
      const free = target ? freeParents(target, live, members).map((m) => m.name) : [];
      const text =
        f.kind === "clash"
          ? `${when}: ${owner} has two things at once.`
          : items.length > 1
            ? `${when}: ${target?.title ?? "A pickup"} clashes with ${owner}'s other plans.`
            : `${when}: ${target?.title ?? "A pickup"} needs a grown-up to do it.`;
      return { kind: f.kind, text, free };
    });

    const changes = previous
      ? all
          .filter((i) => i.changedAt > previous)
          .toSorted((a, b) => b.changedAt.getTime() - a.changedAt.getTime())
          .slice(0, 6)
          .map((i) => {
            const what = i.busy ? `${person(i.sourceMemberId).name} busy` : `“${i.title ?? ""}”`;
            const when = whenText(i, zone);
            if (i.removedAt) return `Removed: ${what}, ${when}`;
            if (i.ownerChangedAt && i.ownerChangedAt > previous)
              return `Now ${person(i.ownerMemberId).name}'s: ${what}, ${when}`;
            if (i.firstSeenAt > previous) return `New: ${what}, ${when}`;
            return `Changed: ${what}, ${when}`;
          })
      : [];

    const failing = sources.filter(
      (s) => s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt),
    );
    return {
      familyName: home?.name ?? null,
      people,
      days: days.map((d, n) => ({
        date: d.date,
        label: dayLabel(d.start, zone),
        today: n === 0,
        cards: live
          .filter((i) => i.startsAt < d.end && i.endsAt > d.start)
          .toSorted(
            (a, b) =>
              Number(b.allDay) - Number(a.allDay) || a.startsAt.getTime() - b.startsAt.getTime(),
          )
          .map(card),
      })),
      flags,
      changes,
      updated: agoText(state.refreshedAt, now),
      refreshing,
      notUpdated: failing.map(
        (s) => `${person(s.memberId).name}'s ${APP_TOOLKITS[s.toolkit]?.name ?? "calendar"}`,
      ),
    };
  });
}

/** Asks for fresh data now (the page's Refresh). */
export async function refreshFamilyWeek(db: Database, userId: string): Promise<void> {
  await withUser(db, userId, (tx) => requestWeekRefresh(tx));
}
