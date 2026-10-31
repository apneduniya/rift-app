import { z } from "zod";
import type { AppAccount, AppsClient, ToolContext } from "../../context.js";
import { fail, ok } from "../../context.js";
import { riftTool } from "../../registry.js";
import { formatLocal, toUtc } from "../../time.js";
import { isGroupTurn, PRIVATE_ONLY } from "../common.js";
import {
  accountError,
  accountInput,
  CALENDAR_TOOLKITS,
  dataOf,
  eachAccount,
  NOTICE,
  readAccounts,
  toolkitName,
  untrusted,
} from "./shared.js";

/**
 * Calendar events from every connected Google and Outlook calendar, merged in time order. Teams
 * meetings are Outlook events marked as Teams online meetings (Graph has no general "list my
 * Teams meetings" call: MICROSOFT_TEAMS_LIST_ONLINE_MEETINGS needs an id filter).
 */
interface GoogleEvent {
  id?: string;
  summary?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: unknown[];
  status?: string;
  updated?: string;
}

/** Graph's `{ dateTime, timeZone }`; dateTime has no offset. */
export interface GraphTime {
  dateTime?: string;
  timeZone?: string;
}

interface OutlookEvent {
  id?: string;
  subject?: string;
  location?: { displayName?: string };
  start?: GraphTime;
  end?: GraphTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  attendees?: unknown[];
  isOnlineMeeting?: boolean;
  onlineMeetingProvider?: string;
  lastModifiedDateTime?: string;
}

/** A Graph time as an instant: UTC unless it names another (IANA) zone. */
export function graphInstant(t: GraphTime | undefined): Date | null {
  const dt = t?.dateTime?.replace(/\.\d+$/, "");
  if (!dt) return null;
  const zone = t?.timeZone ?? "UTC";
  if (zone === "UTC" || zone === "Etc/UTC") return toUtc(`${dt}Z`, "UTC");
  try {
    return toUtc(dt, zone);
  } catch {
    return null; // a Windows zone name: we always ask Graph for UTC, so this shouldn't happen
  }
}

function itemsOf<T>(data: unknown, key: "items" | "value"): T[] {
  const v = dataOf(data)[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

export interface CalendarItem {
  account: string;
  app: string;
  event_id: string | null;
  title: string;
  when: string;
  ends: string | null;
  location: string | null;
  with_people: number;
  teams_meeting?: true;
  updated: string | null;
  /** Sort key, dropped before output. */
  at: number;
}

/**
 * One event, normalised from Google or Outlook: instants for timed events; for all-day events the
 * start of the day (and of the day after its last) in the user's time zone. Shared by
 * `calendar_events` and the Family Week refresh, so both read calendars the same way.
 */
export interface CalendarEvent {
  id: string | null;
  title: string;
  location: string | null;
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  /** For all-day events, the first day as the calendar gives it (YYYY-MM-DD). */
  day: string | null;
  withPeople: number;
  teams: boolean;
  updated: string | null;
}

const title = (t: string | undefined) => (t ?? "(no title)").slice(0, 200);

function safeUtc(local: string, timeZone: string): Date | null {
  try {
    return toUtc(local, timeZone);
  } catch {
    return null;
  }
}

function fromGoogle(e: GoogleEvent, timeZone: string): CalendarEvent {
  const allDay = Boolean(e.start?.date && !e.start.dateTime);
  const day = allDay ? (e.start?.date ?? null) : null;
  return {
    id: e.id ?? null,
    title: title(e.summary),
    location: e.location?.slice(0, 120) ?? null,
    start: allDay
      ? safeUtc(`${e.start?.date}T00:00`, timeZone)
      : e.start?.dateTime
        ? new Date(e.start.dateTime)
        : null,
    end: allDay
      ? e.end?.date
        ? safeUtc(`${e.end.date}T00:00`, timeZone)
        : null
      : e.end?.dateTime
        ? new Date(e.end.dateTime)
        : null,
    allDay,
    day,
    withPeople: Array.isArray(e.attendees) ? e.attendees.length : 0,
    teams: false,
    updated: e.updated ?? null,
  };
}

function fromOutlook(e: OutlookEvent, timeZone: string): CalendarEvent {
  const allDay = e.isAllDay === true;
  const day = allDay ? (e.start?.dateTime?.slice(0, 10) ?? null) : null;
  const endDay = allDay ? (e.end?.dateTime?.slice(0, 10) ?? null) : null;
  return {
    id: e.id ?? null,
    title: title(e.subject),
    location: e.location?.displayName?.slice(0, 120) || null,
    start: allDay ? (day ? safeUtc(`${day}T00:00`, timeZone) : null) : graphInstant(e.start),
    end: allDay ? (endDay ? safeUtc(`${endDay}T00:00`, timeZone) : null) : graphInstant(e.end),
    allDay,
    day,
    withPeople: Array.isArray(e.attendees) ? e.attendees.length : 0,
    teams: e.isOnlineMeeting === true && e.onlineMeetingProvider === "teamsForBusiness",
    updated: e.lastModifiedDateTime ?? null,
  };
}

/**
 * One account's events between two instants (primary calendar, at most 100; no paging yet).
 * Cancelled events are left out. `userId` is whose connection it is.
 */
export async function readCalendarEvents(
  apps: AppsClient,
  userId: string,
  account: Pick<AppAccount, "label" | "toolkit">,
  start: Date,
  end: Date,
  timeZone: string,
): Promise<
  { ok: true; events: CalendarEvent[] } | { ok: false; error: string; notConnected?: boolean }
> {
  if (account.toolkit === "outlook") {
    const r = await apps.execute(
      userId,
      "OUTLOOK_GET_CALENDAR_VIEW",
      {
        user_id: "me",
        start_datetime: start.toISOString(),
        end_datetime: end.toISOString(),
        timezone: "UTC",
        top: 100,
      },
      account.label,
    );
    if (!r.ok)
      return { ok: false, error: r.error, ...(r.notConnected ? { notConnected: true } : {}) };
    return {
      ok: true,
      events: itemsOf<OutlookEvent>(r.data, "value")
        .filter((e) => !e.isCancelled)
        .map((e) => fromOutlook(e, timeZone)),
    };
  }
  const r = await apps.execute(
    userId,
    "GOOGLECALENDAR_EVENTS_LIST",
    {
      calendarId: "primary",
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 100,
      timeZone,
    },
    account.label,
  );
  if (!r.ok)
    return { ok: false, error: r.error, ...(r.notConnected ? { notConnected: true } : {}) };
  return {
    ok: true,
    events: itemsOf<GoogleEvent>(r.data, "items")
      .filter((e) => e.status !== "cancelled")
      .map((e) => fromGoogle(e, timeZone)),
  };
}

function toItem(e: CalendarEvent, account: AppAccount, timeZone: string): CalendarItem {
  return {
    account: account.label,
    app: toolkitName(account.toolkit),
    event_id: e.id,
    title: e.title,
    when: e.allDay ? `${e.day ?? ""} (all day)` : e.start ? formatLocal(e.start, timeZone) : "",
    ends: !e.allDay && e.end ? formatLocal(e.end, timeZone) : null,
    location: e.location,
    with_people: e.withPeople,
    ...(e.teams ? { teams_meeting: true as const } : {}),
    updated: e.updated,
    at: e.start?.getTime() ?? 0,
  };
}

async function readCalendar(
  ctx: ToolContext,
  account: AppAccount,
  start: Date,
  end: Date,
): Promise<{ ok: true; items: CalendarItem[] } | { ok: false; error: object }> {
  const apps = ctx.apps;
  if (!apps) return { ok: false, error: accountError(account, "not connected", true) };
  const r = await readCalendarEvents(apps, ctx.claims.userId, account, start, end, ctx.timeZone);
  if (!r.ok) return { ok: false, error: accountError(account, r.error, r.notConnected) };
  return { ok: true, items: r.events.map((e) => toItem(e, account, ctx.timeZone)) };
}

export const calendarEvents = riftTool({
  name: "calendar_events",
  description:
    "The user's calendar events between two dates (inclusive), in their time zone, from every connected Google and Outlook calendar (Teams meetings included). Each event names its account and event_id.",
  input: z.strictObject({
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("YYYY-MM-DD"),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("YYYY-MM-DD, at most 31 days after from"),
    account: z.string().max(320).optional().describe(accountInput("calendar")),
  }),
  policy: untrusted("calendar.read"),
  async run(ctx: ToolContext, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const start = toUtc(`${args.from}T00:00`, ctx.timeZone);
    const end = toUtc(`${args.to}T23:59`, ctx.timeZone);
    if (!start || !end || end < start || end.getTime() - start.getTime() > 32 * 86_400_000) {
      return fail("Use dates YYYY-MM-DD, at most 31 days apart.");
    }
    const accounts = await readAccounts(ctx, CALENDAR_TOOLKITS, "Calendar", args.account);
    if (!accounts.ok) return fail(accounts.error);
    const { items, errors } = await eachAccount(accounts.accounts, (a) =>
      readCalendar(ctx, a, start, end),
    );
    if (items.length === 0 && errors.length === accounts.accounts.length)
      return fail(`Couldn't read the calendar: ${JSON.stringify(errors)}`);
    const events = items.toSorted((a, b) => a.at - b.at).map(({ at: _at, ...e }) => e);
    return ok({
      notice: NOTICE,
      source: "calendar",
      events,
      ...(errors.length > 0 ? { not_read: errors } : {}),
    });
  },
});
