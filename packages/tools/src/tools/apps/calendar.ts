import { z } from "zod";
import type { AppAccount, ToolContext } from "../../context.js";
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

const title = (t: string | undefined) => (t ?? "(no title)").slice(0, 200);

function fromGoogle(e: GoogleEvent, account: AppAccount, timeZone: string): CalendarItem {
  const allDay = Boolean(e.start?.date && !e.start.dateTime);
  const start = e.start?.dateTime ? new Date(e.start.dateTime) : null;
  return {
    account: account.label,
    app: toolkitName(account.toolkit),
    event_id: e.id ?? null,
    title: title(e.summary),
    when: allDay ? `${e.start?.date ?? ""} (all day)` : start ? formatLocal(start, timeZone) : "",
    ends: e.end?.dateTime ? formatLocal(new Date(e.end.dateTime), timeZone) : null,
    location: e.location?.slice(0, 120) ?? null,
    with_people: Array.isArray(e.attendees) ? e.attendees.length : 0,
    updated: e.updated ?? null,
    at: allDay
      ? (toUtc(`${e.start?.date}T00:00`, timeZone)?.getTime() ?? 0)
      : (start?.getTime() ?? 0),
  };
}

function fromOutlook(e: OutlookEvent, account: AppAccount, timeZone: string): CalendarItem {
  const start = graphInstant(e.start);
  const end = graphInstant(e.end);
  const day = e.start?.dateTime?.slice(0, 10) ?? "";
  const teams = e.isOnlineMeeting === true && e.onlineMeetingProvider === "teamsForBusiness";
  return {
    account: account.label,
    app: toolkitName(account.toolkit),
    event_id: e.id ?? null,
    title: title(e.subject),
    when: e.isAllDay ? `${day} (all day)` : start ? formatLocal(start, timeZone) : "",
    ends: !e.isAllDay && end ? formatLocal(end, timeZone) : null,
    location: e.location?.displayName?.slice(0, 120) || null,
    with_people: Array.isArray(e.attendees) ? e.attendees.length : 0,
    ...(teams ? { teams_meeting: true as const } : {}),
    updated: e.lastModifiedDateTime ?? null,
    at: e.isAllDay ? (toUtc(`${day}T00:00`, timeZone)?.getTime() ?? 0) : (start?.getTime() ?? 0),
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
  if (account.toolkit === "outlook") {
    const r = await apps.execute(
      ctx.claims.userId,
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
    if (!r.ok) return { ok: false, error: accountError(account, r.error, r.notConnected) };
    const items = itemsOf<OutlookEvent>(r.data, "value")
      .filter((e) => !e.isCancelled)
      .map((e) => fromOutlook(e, account, ctx.timeZone));
    return { ok: true, items };
  }
  const r = await apps.execute(
    ctx.claims.userId,
    "GOOGLECALENDAR_EVENTS_LIST",
    {
      calendarId: "primary",
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 100,
      timeZone: ctx.timeZone,
    },
    account.label,
  );
  if (!r.ok) return { ok: false, error: accountError(account, r.error, r.notConnected) };
  const items = itemsOf<GoogleEvent>(r.data, "items")
    .filter((e) => e.status !== "cancelled")
    .map((e) => fromGoogle(e, account, ctx.timeZone));
  return { ok: true, items };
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
