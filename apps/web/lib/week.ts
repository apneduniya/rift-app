import {
  agoText,
  APP_TOOLKITS,
  freeParents,
  isPickup,
  WEEK_CALENDAR_TOOLKITS,
  WEEK_VIEW_STALE_MS,
  type WeekMember,
  weekDays,
  weekFlags,
  whenText,
} from "@rift/core";
import {
  type Database,
  type FamilyMemberRow,
  type MemberColour,
  myFamily,
  myWeekAsks,
  openWeek,
  requestWeekRefresh,
  schema,
  type Tx,
  type WeekItemRow,
  weekItems,
  weekLastSeen,
  weekOpenAsks,
  weekSources,
  weekState,
  withUser,
} from "@rift/db";
import { and, eq, inArray } from "drizzle-orm";

/**
 * Family Week (ADR-0022) as plain data for the page and for Home: read from the stored week
 * through the database's own checks (membership, per-item visibility), never from the apps.
 * Opening the page records the view (the "changed since you last looked" strip) and asks for
 * fresh data when it is older than 15 minutes; the worker does the refresh. Home only peeks: it
 * records nothing and asks for nothing.
 */
export interface WeekPerson {
  id: string;
  name: string;
  role: WeekMember["role"];
  colour: MemberColour | null;
  me: boolean;
}

/** An open ask on an item: who was asked, and whose yes it waits for. */
export interface WeekAsk {
  id: string;
  /** The new owner if it's a yes. */
  to: WeekPerson;
  /** Whose yes it waits for: `to`, or the owner for an "I'll take it". */
  waitingFor: WeekPerson;
  /** Who asked (null if they have left the family). */
  asker: WeekPerson | null;
  /** It waits for the viewer's own yes. */
  mine: boolean;
}

export interface WeekCard {
  id: string;
  /** "Busy" for a busy/free account's block. */
  title: string;
  busy: boolean;
  /** "4 pm to 5 pm" or "All day". */
  time: string;
  /** "4 pm", or "All day". */
  start: string;
  /** "Thu 22 Oct, 4 pm to 5 pm". */
  when: string;
  location: string | null;
  allDay: boolean;
  startsAt: Date;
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
  /** The clash or pickup gap it is part of ("Needs a look"). */
  flag: WeekFlagView | null;
  ask: WeekAsk | null;
  /**
   * A family item (ADR-0022 amendment, 2026-10-21): it was handed over, so the family sees it in
   * full whatever its calendar's sharing level.
   */
  familyItem: boolean;
  /** It is on one of the viewer's own calendars (only they can make a family item private). */
  mine: boolean;
  /**
   * For the viewer's own items: how that calendar is shared, so "Make private" can say what the
   * family will see (busy/free: "busy" again; family items: still in full). Null for others'.
   */
  calendarSharing: "family_items" | "busy_free" | null;
}

export interface WeekDay {
  date: string;
  /** "Thursday 22 Oct". */
  label: string;
  /** "Thu". */
  weekday: string;
  /** "22". */
  dayOfMonth: string;
  today: boolean;
  cards: WeekCard[];
}

export interface WeekFlagView {
  kind: "clash" | "pickup_gap";
  /** `${when}: ${detail}`. */
  text: string;
  /** "Thu 22 Oct, 4 pm to 4:30 pm". */
  when: string;
  /** "Swim pickup needs a grown-up to do it." */
  detail: string;
  /** Parents free then, by first name. */
  free: string[];
  /** The item to open for it (the pickup, or the first of the clash). */
  itemId: string | null;
  itemIds: string[];
}

export interface WeekChange {
  text: string;
  /** The item to open, unless it was removed. */
  itemId: string | null;
}

export interface WeekView {
  familyName: string | null;
  people: WeekPerson[];
  me: WeekPerson;
  parent: boolean;
  days: WeekDay[];
  flags: WeekFlagView[];
  changes: WeekChange[];
  updated: string;
  /** A read is asked for or running: the page updates itself when it lands. */
  refreshing: boolean;
  /** The viewer has a calendar that hasn't been read yet (just connected). */
  firstRead: boolean;
  /** Sources whose last read failed: their items are the last snapshot. */
  notUpdated: string[];
}

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

const fmt = (d: Date, timeZone: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...o, timeZone }).format(d);

const dayLabel = (d: Date, timeZone: string) =>
  fmt(d, timeZone, { weekday: "long", day: "numeric", month: "short" }).replace(",", "");

const timeOf = (i: WeekItemRow, timeZone: string) =>
  i.allDay ? "All day" : (whenText(i, timeZone).split(", ")[1] ?? "");

/** Everything a week read needs, under the person's own RLS. Null: they're in no family. */
async function readWeek(tx: Tx, userId: string, now: Date) {
  const family = await myFamily(tx);
  const me = family.find((m) => m.userId === userId);
  if (!me) return null;
  const [user] = await tx
    .select({ timeZone: schema.users.timeZone })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const zone = user?.timeZone ?? "Asia/Singapore";
  const days = weekDays(now, zone);
  const start = days[0]?.start ?? now;
  const end = days.at(-1)?.end ?? now;
  const all = await weekItems(tx, start, end);
  const asks = await weekOpenAsks(tx);
  // The viewer's own calendars' sharing levels (their own rows, under RLS).
  const A = schema.connectedAccounts;
  const accounts = await tx
    .select({ toolkit: A.toolkit, email: A.email, sharing: A.sharing })
    .from(A)
    .where(eq(A.userId, userId));
  const people: WeekPerson[] = family.map((m) => ({
    id: m.id,
    name: first(m.name),
    role: m.role,
    colour: m.colour,
    me: m.id === me.id,
  }));
  const sharing = new Map(accounts.map((a) => [`${a.toolkit}|${a.email}`, a.sharing]));
  return { family, me, zone, days, all, asks, people, sharing };
}

type Read = NonNullable<Awaited<ReturnType<typeof readWeek>>>;

/** Cards, flags and days from a read: the same for the page and Home. */
function shape({ me, zone, days, all, asks, people, sharing }: Read, now: Date) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const person = (id: string): WeekPerson =>
    byId.get(id) ?? { id, name: "Someone", role: "child", colour: null, me: false };
  const parent = me.role === "admin" || me.role === "co_admin";
  const live = all.filter((i) => i.removedAt === null);
  const members: WeekMember[] = people.map(({ id, name, role, colour }) => ({
    id,
    name,
    role,
    colour,
  }));
  const pairs = new Map(live.map((i) => [i.id, i]));
  const flags: WeekFlagView[] = weekFlags(live, members).map((f) => {
    const items = f.itemIds.flatMap((id) => pairs.get(id) ?? []);
    const target = items.find((i) => isPickup(i.title)) ?? items[0];
    const when = target ? whenText(target, zone) : "";
    const owner = person(f.memberId).name;
    const free = target ? freeParents(target, live, members).map((m) => m.name) : [];
    const detail =
      f.kind === "clash"
        ? `${owner} has two things at once.`
        : items.length > 1
          ? `${target?.title ?? "A pickup"} clashes with ${owner}'s other plans.`
          : `${target?.title ?? "A pickup"} needs a grown-up to do it.`;
    return {
      kind: f.kind,
      text: `${when}: ${detail}`,
      when,
      detail,
      free,
      itemId: target?.id ?? null,
      itemIds: f.itemIds,
    };
  });
  const flagOf = new Map<string, WeekFlagView>();
  for (const f of flags) for (const id of f.itemIds) if (!flagOf.has(id)) flagOf.set(id, f);
  const askOf = new Map<string, WeekAsk>();
  for (const a of asks)
    if (!askOf.has(a.itemId))
      askOf.set(a.itemId, {
        id: a.id,
        to: person(a.toMemberId),
        waitingFor: person(a.answerMemberId),
        asker: a.askerMemberId ? person(a.askerMemberId) : null,
        mine: a.answerMemberId === me.id,
      });

  const card = (i: WeekItemRow): WeekCard => ({
    id: i.id,
    title: i.busy ? "Busy" : (i.title ?? ""),
    busy: i.busy,
    time: timeOf(i, zone),
    start: i.allDay ? "All day" : (timeOf(i, zone).split(" to ")[0] ?? ""),
    when: whenText(i, zone),
    location: i.busy ? null : i.location,
    allDay: i.allDay,
    startsAt: i.startsAt,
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
    flag: flagOf.get(i.id) ?? null,
    ask: askOf.get(i.id) ?? null,
    familyItem: i.familyItem,
    mine: i.mine,
    calendarSharing: i.mine ? (sharing.get(`${i.toolkit}|${i.account}`) ?? null) : null,
  });

  const weekDaysView: WeekDay[] = days.map((d, n) => ({
    date: d.date,
    label: dayLabel(d.start, zone),
    weekday: fmt(d.start, zone, { weekday: "short" }),
    dayOfMonth: fmt(d.start, zone, { day: "numeric" }),
    today: n === 0,
    cards: live
      .filter((i) => i.startsAt < d.end && i.endsAt > d.start)
      .toSorted(
        (a, b) =>
          Number(b.allDay) - Number(a.allDay) || a.startsAt.getTime() - b.startsAt.getTime(),
      )
      .map(card),
  }));
  return { person, parent, flags, days: weekDaysView };
}

/** Null when the person isn't in a family: the page is then private to them. */
export async function loadFamilyWeek(
  db: Database,
  userId: string,
  now: Date,
): Promise<WeekView | null> {
  return withUser(db, userId, async (tx) => {
    const read = await readWeek(tx, userId, now);
    if (!read) return null;
    const [home] = await tx
      .select({ name: schema.households.name })
      .from(schema.households)
      .limit(1);
    // Opening it again within 10 minutes keeps comparing with the look before (`week_open`), so
    // opening an item (`?item=`) doesn't clear the strip.
    const previous = await openWeek(tx);
    const state = await weekState(tx);
    const sources = await weekSources(tx);
    // A calendar of the viewer's that no read has stored yet: it was connected a moment ago.
    const calendars = await tx
      .select({ toolkit: schema.connectedAccounts.toolkit })
      .from(schema.connectedAccounts)
      .where(
        and(
          eq(schema.connectedAccounts.userId, userId),
          eq(schema.connectedAccounts.status, "ok"),
          inArray(schema.connectedAccounts.toolkit, [...WEEK_CALENDAR_TOOLKITS]),
        ),
      );
    const firstRead = calendars.some(
      (c) => !sources.some((s) => s.mine && s.toolkit === c.toolkit),
    );
    const stale =
      !state.refreshedAt || now.getTime() - state.refreshedAt.getTime() > WEEK_VIEW_STALE_MS;
    if (stale || firstRead) await requestWeekRefresh(tx);
    const refreshing = stale || firstRead || state.refreshRequestedAt !== null;
    const { person, parent, flags, days } = shape(read, now);
    const { all, zone, people } = read;

    const changes: WeekChange[] = previous
      ? all
          .filter((i) => i.changedAt > previous)
          .toSorted((a, b) => b.changedAt.getTime() - a.changedAt.getTime())
          .slice(0, 6)
          .map((i) => {
            const what = i.busy ? `${person(i.sourceMemberId).name} busy` : `“${i.title ?? ""}”`;
            const when = whenText(i, zone);
            const itemId = i.removedAt ? null : i.id;
            if (i.removedAt) return { text: `Removed: ${what}, ${when}`, itemId };
            if (i.ownerChangedAt && i.ownerChangedAt > previous)
              return { text: `Now ${person(i.ownerMemberId).name}'s: ${what}, ${when}`, itemId };
            if (i.firstSeenAt > previous) return { text: `New: ${what}, ${when}`, itemId };
            return { text: `Changed: ${what}, ${when}`, itemId };
          })
      : [];

    const failing = sources.filter(
      (s) => s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt),
    );
    return {
      familyName: home?.name ?? null,
      people,
      me: person(read.me.id),
      parent,
      days,
      flags,
      changes,
      updated: agoText(state.refreshedAt, now),
      refreshing,
      firstRead,
      notUpdated: failing.map(
        (s) => `${person(s.memberId).name}'s ${APP_TOOLKITS[s.toolkit]?.name ?? "calendar"}`,
      ),
    };
  });
}

/** One card of the week (the `?item=` drawer), or null if it isn't on it any more. */
export function findCard(week: WeekView, id: string): WeekCard | null {
  for (const d of week.days) {
    const c = d.cards.find((x) => x.id === id);
    if (c) return c;
  }
  return null;
}

/** An open ask waiting for the viewer's yes (Home "Asked of you"). */
export interface AskForYou {
  id: string;
  itemId: string;
  title: string;
  when: string;
  asker: WeekPerson | null;
  askerName: string;
  /** The owner when it was asked (for an ask to take it). */
  ownerName: string;
  /** The viewer owns it and `toName` asked to take it ("Give it" / "Keep it"). */
  take: boolean;
  toName: string;
}

/** Home's look at Family Week: read only (no view recorded, no refresh asked for). */
export interface WeekPeek {
  me: WeekPerson;
  parent: boolean;
  /** The seven days, each with its items' owner colours (the tile's mini week). */
  days: Array<{ date: string; weekday: string; colours: Array<MemberColour | null> }>;
  /** Items changed since the viewer last opened Family Week; null if they never have. */
  unseen: number | null;
  /** The viewer's own items today and tomorrow. */
  today: WeekCard[];
  tomorrow: WeekCard[];
  /** Pickup gaps tomorrow on other people's items (parents only; the viewer's own are in `tomorrow`). */
  gaps: Array<WeekFlagView & { card: WeekCard }>;
  asks: AskForYou[];
}

/** The viewer's own items on a day. */
const own = (d: WeekDay | undefined) => (d?.cards ?? []).filter((c) => c.owner.me);

export async function peekFamilyWeek(
  db: Database,
  userId: string,
  now: Date,
): Promise<WeekPeek | null> {
  return withUser(db, userId, async (tx) => {
    const read = await readWeek(tx, userId, now);
    if (!read) return null;
    const seen = await weekLastSeen(tx);
    const mine = await myWeekAsks(tx);
    const { person, parent, flags, days } = shape(read, now);
    const byUser = new Map(
      read.family.flatMap((m: FamilyMemberRow) => (m.userId ? [[m.userId, m.id] as const] : [])),
    );
    const tomorrow = days[1];
    const cardsTomorrow = new Map((tomorrow?.cards ?? []).map((c) => [c.id, c]));
    return {
      me: person(read.me.id),
      parent,
      days: days.map((d) => ({
        date: d.date,
        weekday: d.weekday,
        colours: d.cards.filter((c) => !c.busy).map((c) => c.owner.colour),
      })),
      unseen: seen ? read.all.filter((i) => i.changedAt > seen).length : null,
      today: own(days[0]),
      tomorrow: own(tomorrow),
      gaps: parent
        ? flags.flatMap((f) => {
            const card = f.kind === "pickup_gap" && f.itemId ? cardsTomorrow.get(f.itemId) : null;
            return card && !card.owner.me ? [{ ...f, card }] : [];
          })
        : [],
      asks: mine.map((a) => {
        const askerMember = a.askedBy ? byUser.get(a.askedBy) : undefined;
        const askerName = first(a.askerName ?? "Someone");
        return {
          id: a.id,
          itemId: a.itemId,
          title: a.title ?? "An item",
          when: whenText(a, read.zone),
          asker: askerMember ? person(askerMember) : null,
          askerName,
          ownerName: first(a.fromName ?? askerName),
          take: a.take,
          toName: first(a.toName ?? "Someone"),
        };
      }),
    };
  });
}

/** Asks for fresh data now (the page's Refresh). */
export async function refreshFamilyWeek(db: Database, userId: string): Promise<void> {
  await withUser(db, userId, (tx) => requestWeekRefresh(tx));
}
