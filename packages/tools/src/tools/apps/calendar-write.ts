import { noteOtieEvent, requestWeekRefresh, withUser } from "@rift/db";
import { z } from "zod";
import type { Prepared } from "../../registry.js";
import { fail, ok, type ToolContext } from "../../context.js";
import { ownError, riftTool } from "../../registry.js";
import { formatLocal, toLocalIso, toUtc } from "../../time.js";
import { isGroupTurn, PRIVATE_ONLY, sameThing } from "../common.js";
import { graphInstant, type GraphTime, readCalendarEvents } from "./calendar.js";
import {
  accountInput,
  addresses,
  CALENDAR_TOOLKITS,
  dataOf,
  echoesOutside,
  outward,
  ownWrite,
  writeAccount,
} from "./shared.js";

/**
 * Adding, moving and removing events (ADR-0010 §1). On the user's own calendar with nobody else
 * on the event: `calendar.write_own` (done, then told). Anything that invites or notifies other
 * people: `calendar.invite` (ask first, with a card naming them). Who is on an existing event is
 * looked up by code in `prepare`, never taken from the model.
 */
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const when = z
  .string()
  .regex(LOCAL)
  .describe("Local time YYYY-MM-DDTHH:mm in the user's time zone");

function safeUtc(local: string, timeZone: string): Date | null {
  try {
    return toUtc(local, timeZone);
  } catch {
    return null;
  }
}

const nextDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Who else is on an event, as the calendar says. */
export interface Others {
  others: string[];
}
const withGuests = (a: Others) => a.others.length > 0;
const guestScope = (a: { account: string } & Others) => ({
  account: a.account,
  recipients: a.others,
});
const guestLine = (a: Others) =>
  a.others.length > 0 ? `\nThey'll be told: ${a.others.join(", ")}.` : "";

/**
 * After a change on a calendar, Family Week reads the calendars again (the worker, within a
 * minute) rather than waiting for its 15-minute cadence. Someone in no family has no week.
 */
async function weekChanged(ctx: ToolContext): Promise<void> {
  await withUser(ctx.db, ctx.claims.userId, (tx) => requestWeekRefresh(tx)).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------
// Add

/** `source` of a Family Week handover's add, which moves an event on purpose: never skipped. */
export const HANDOVER_SOURCE = "a handover";

/**
 * The event already on the calendar when a request is repeated: same name, same start (or the
 * same day, all day). Null when there is none or the calendar can't be read; adding goes ahead.
 */
async function alreadyThere(ctx: ToolContext, a: AddArgs): Promise<string | null> {
  const apps = ctx.apps;
  if (a.source === HANDOVER_SOURCE) return null;
  const from = a.date
    ? safeUtc(`${a.date}T00:00`, a.timeZone)
    : a.start && safeUtc(a.start, a.timeZone);
  const to = a.date
    ? safeUtc(`${nextDay(a.date)}T00:00`, a.timeZone)
    : a.end && safeUtc(a.end, a.timeZone);
  if (!apps || !from || !to) return null;
  const r = await readCalendarEvents(
    apps,
    ctx.claims.userId,
    { label: a.account, toolkit: a.toolkit },
    from,
    to,
    a.timeZone,
  );
  if (!r.ok) return null;
  const same = r.events.find(
    (e) =>
      sameThing(e.title, a.title) &&
      (a.date ? e.allDay && e.day === a.date : !e.allDay && e.start?.getTime() === from.getTime()),
  );
  return same ? (same.id ?? "") : null;
}

const AddInput = z.strictObject({
  title: z.string().min(1).max(200),
  start: when.optional(),
  end: when.optional().describe("Local end time; defaults to an hour after start"),
  date: z.string().regex(DATE).optional().describe("For an all-day event instead of start/end"),
  location: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  invite: z
    .array(z.email())
    .max(20)
    .optional()
    .describe("Guests to invite. Leave out for an event only on the user's calendar."),
  account: z.string().max(320).optional().describe(accountInput("calendar")),
  source: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe(
      'Where it came from, shown on Family Week ("<name>\'s voice note", "school email"). Default: chat.',
    ),
  for_member: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .describe("The family member it is for (first name): its owner on Family Week"),
});

interface AddArgs extends Others {
  account: string;
  toolkit: string;
  title: string;
  /** Local wall-clock start/end (timed), or an all-day date. */
  start?: string;
  end?: string;
  date?: string;
  location?: string;
  notes?: string;
  timeZone: string;
  source?: string;
  forMember?: string;
}

async function prepareAdd(
  ctx: ToolContext,
  args: z.infer<typeof AddInput>,
): Promise<Prepared<AddArgs>> {
  if (isGroupTurn(ctx)) return { ok: false, error: PRIVATE_ONLY };
  if (!args.date === !args.start)
    return { ok: false, error: "Give either start (and maybe end) or an all-day date." };
  const acct = await writeAccount(ctx, CALENDAR_TOOLKITS, "calendar", args.account);
  if (!acct.ok) return acct;
  let start: string | undefined;
  let end: string | undefined;
  if (args.start) {
    const s = safeUtc(args.start, ctx.timeZone);
    const e = args.end ? safeUtc(args.end, ctx.timeZone) : s && new Date(s.getTime() + 3_600_000);
    if (!s || !e || e <= s) return { ok: false, error: "The end must be after the start." };
    start = args.start;
    end = args.end ?? toLocalIso(e, ctx.timeZone).slice(0, 16);
  }
  return {
    ok: true,
    args: {
      account: acct.account.label,
      toolkit: acct.account.toolkit,
      title: args.title,
      ...(start && end ? { start, end } : {}),
      ...(args.date ? { date: args.date } : {}),
      ...(args.location ? { location: args.location } : {}),
      ...(args.notes ? { notes: args.notes } : {}),
      others: addresses(args.invite).filter((a) => a !== acct.account.label.toLowerCase()),
      timeZone: ctx.timeZone,
      ...(args.source ? { source: args.source } : {}),
      ...(args.for_member ? { forMember: args.for_member } : {}),
    },
  };
}

function describeTime(a: { start?: string; end?: string; date?: string; timeZone: string }) {
  if (a.date) return `${a.date} (all day)`;
  const s = a.start ? safeUtc(a.start, a.timeZone) : null;
  const e = a.end ? safeUtc(a.end, a.timeZone) : null;
  return s ? `${formatLocal(s, a.timeZone)}${e ? ` to ${formatLocal(e, a.timeZone)}` : ""}` : "";
}

export const calendarAddEvent = riftTool({
  name: "calendar_add_event",
  description:
    "Add an event to the user's calendar. Without invite it goes only on their calendar; with invite, guests get an invitation (the user approves first). An event with the same name at the same time isn't added twice (already_there).",
  input: AddInput,
  prepare: prepareAdd,
  // Not marked as echoing outside text: its result is the model's own arguments and an id.
  policy: ownWrite<AddArgs>("calendar.write_own"),
  stricter: { when: withGuests, policy: outward<AddArgs>("calendar.invite", guestScope) },
  card: (a) =>
    `📅 Add “${a.title}” on ${describeTime(a)} to ${a.account}'s calendar and invite ${a.others.join(", ")}?`,
  record: {
    summary: (a, data) =>
      (data as { already_there?: unknown } | undefined)?.already_there === true
        ? `“${a.title}” was already on ${a.account}: ${describeTime(a)}`
        : `Added “${a.title}” to ${a.account}: ${describeTime(a)}${a.others.length > 0 ? `, invited ${a.others.join(", ")}` : ""}`,
    // Undo removes it again, only for an event on the person's own calendar with nobody else on it,
    // and never one that was already there.
    undo: (a, data) => {
      const id = (data as { id?: unknown } | null)?.id;
      return a.others.length === 0 && typeof id === "string"
        ? { tool: "calendar_delete_event", input: { event_id: id, account: a.account } }
        : null;
    },
  },
  async run(ctx, a) {
    const apps = ctx.apps;
    if (!apps) return fail("Calendar isn't connected.");
    const existing = await alreadyThere(ctx, a);
    if (existing !== null) {
      return ok({
        added: false,
        already_there: true,
        account: a.account,
        when: describeTime(a),
        tell_user: "Say it was already on their calendar, so you didn't add it again.",
      });
    }
    const guests = a.others.length > 0 ? { guests: a.others } : {};
    const r =
      a.toolkit === "outlook"
        ? await apps.execute(
            ctx.claims.userId,
            "OUTLOOK_CALENDAR_CREATE_EVENT",
            {
              user_id: "me",
              subject: a.title,
              start_datetime: a.date ? `${a.date}T00:00:00` : `${a.start}:00`,
              end_datetime: a.date ? `${nextDay(a.date)}T00:00:00` : `${a.end}:00`,
              time_zone: a.timeZone,
              ...(a.date ? { is_all_day: true } : {}),
              ...(a.location ? { location: a.location } : {}),
              ...(a.notes ? { body: a.notes } : {}),
              ...(a.others.length > 0 ? { attendees_info: a.others } : {}),
            },
            a.account,
          )
        : await apps.execute(
            ctx.claims.userId,
            "GOOGLECALENDAR_CREATE_EVENT",
            {
              calendar_id: "primary",
              summary: a.title,
              ...(a.date
                ? { start_date: a.date, end_date: nextDay(a.date) }
                : { start_datetime: `${a.start}:00`, end_datetime: `${a.end}:00` }),
              timezone: a.timeZone,
              create_meeting_room: false,
              send_updates: a.others.length > 0 ? "all" : "none",
              ...(a.location ? { location: a.location } : {}),
              ...(a.notes ? { description: a.notes } : {}),
              ...(a.others.length > 0 ? { attendees: a.others } : {}),
            },
            a.account,
          );
    if (!r.ok) return fail(`Couldn't add the event: ${r.error}`);
    await weekChanged(ctx);
    const id = dataOf(r.data)["id"];
    // Family Week marks events Otie added, with their source and owner (ADR-0022).
    const marked =
      typeof id === "string"
        ? await withUser(ctx.db, ctx.claims.userId, (tx) =>
            noteOtieEvent(tx, {
              toolkit: a.toolkit,
              account: a.account,
              externalId: id,
              source: a.source ?? "chat",
              ownerName: a.forMember ?? null,
            }),
          ).then(
            () => true,
            () => false,
          )
        : false;
    return ok({
      added: true,
      id: typeof id === "string" ? id : null,
      ...(marked ? {} : { family_week: "not marked as added by Otie" }),
      account: a.account,
      when: describeTime(a),
      ...guests,
      tell_user: "Say it's on their calendar, in one line.",
    });
  },
});

// ---------------------------------------------------------------------------------------------
// Move and remove: look the event up first.

const EventRef = {
  event_id: z.string().min(1).max(1024).describe("event_id from calendar_events"),
  account: z
    .string()
    .max(320)
    .optional()
    .describe("The account the event came from (from calendar_events)"),
};

export interface Found extends Others {
  account: string;
  toolkit: string;
  event_id: string;
  title: string;
  start: Date | null;
  end: Date | null;
}

export async function findEvent(
  ctx: ToolContext,
  args: { event_id: string; account?: string | undefined },
): Promise<Prepared<Found>> {
  if (isGroupTurn(ctx)) return ownError(PRIVATE_ONLY);
  const acct = await writeAccount(ctx, CALENDAR_TOOLKITS, "calendar", args.account);
  if (!acct.ok) return acct;
  const apps = ctx.apps;
  if (!apps) return ownError("Calendar isn't connected.");
  const me = acct.account.label.toLowerCase();
  const outlook = acct.account.toolkit === "outlook";
  const r = await apps.execute(
    ctx.claims.userId,
    outlook ? "OUTLOOK_GET_EVENT" : "GOOGLECALENDAR_EVENTS_GET",
    outlook
      ? { user_id: "me", event_id: args.event_id }
      : { calendar_id: "primary", event_id: args.event_id },
    acct.account.label,
  );
  // The provider's error text: outside.
  if (!r.ok) return { ok: false, error: `Couldn't find that event: ${r.error}`, outside: true };
  const e = dataOf(r.data);
  const people = Array.isArray(e["attendees"]) ? (e["attendees"] as Record<string, unknown>[]) : [];
  const others = addresses(
    people.flatMap((p) => {
      if (outlook) {
        const address = (p["emailAddress"] as { address?: unknown } | undefined)?.address;
        return typeof address === "string" ? [address] : [];
      }
      return p["self"] === true || p["resource"] === true || typeof p["email"] !== "string"
        ? []
        : [p["email"]];
    }),
  ).filter((a) => a !== me);
  const time = (t: unknown): Date | null => {
    if (outlook) return graphInstant(t as GraphTime);
    const g = t as { dateTime?: string; date?: string } | undefined;
    if (g?.dateTime) return new Date(g.dateTime);
    return g?.date ? safeUtc(`${g.date}T00:00`, ctx.timeZone) : null;
  };
  const name = outlook ? e["subject"] : e["summary"];
  return {
    ok: true,
    args: {
      account: acct.account.label,
      toolkit: acct.account.toolkit,
      event_id: args.event_id,
      title: typeof name === "string" && name ? name.slice(0, 200) : "(no title)",
      start: time(e["start"]),
      end: time(e["end"]),
      others,
    },
  };
}

interface MoveArgs extends Omit<Found, "start" | "end"> {
  from: string;
  /** Where it was, local "YYYY-MM-DDTHH:mm" (for undo); absent if the calendar didn't say. */
  wasStart?: string;
  wasEnd?: string;
  start: string;
  end: string;
  timeZone: string;
}

export const calendarMoveEvent = riftTool({
  name: "calendar_move_event",
  description:
    "Move one of the user's calendar events to a new time (keeps its length unless end is given). If other people are on it, they're told, so the user approves first.",
  input: z.strictObject({ ...EventRef, start: when, end: when.optional() }),
  async prepare(ctx, args): Promise<Prepared<MoveArgs>> {
    const found = await findEvent(ctx, args);
    if (!found.ok) return found;
    const { start: was, end: wasEnd, ...event } = found.args;
    const s = safeUtc(args.start, ctx.timeZone);
    const length = was && wasEnd ? wasEnd.getTime() - was.getTime() : 3_600_000;
    const e = args.end ? safeUtc(args.end, ctx.timeZone) : s && new Date(s.getTime() + length);
    if (!s || !e || e <= s) return ownError("The end must be after the start.");
    return {
      ok: true,
      args: {
        ...event,
        from: was ? formatLocal(was, ctx.timeZone) : "its current time",
        ...(was && wasEnd
          ? {
              wasStart: toLocalIso(was, ctx.timeZone).slice(0, 16),
              wasEnd: toLocalIso(wasEnd, ctx.timeZone).slice(0, 16),
            }
          : {}),
        start: args.start,
        end: toLocalIso(e, ctx.timeZone).slice(0, 16),
        timeZone: ctx.timeZone,
      },
    };
  },
  policy: echoesOutside(ownWrite<MoveArgs>("calendar.write_own")),
  stricter: {
    when: withGuests,
    policy: echoesOutside(outward<MoveArgs>("calendar.invite", guestScope)),
  },
  card: (a) =>
    `📅 Move “${a.title}” (${a.account}) from ${a.from} to ${describeTime(a)}?${guestLine(a)}`,
  record: {
    summary: (a) => `Moved “${a.title}” (${a.account}) from ${a.from} to ${describeTime(a)}`,
    // Undo moves it back, only with nobody else on the event and the old time known.
    undo: (a) =>
      a.others.length === 0 && a.wasStart && a.wasEnd
        ? {
            tool: "calendar_move_event",
            input: { event_id: a.event_id, account: a.account, start: a.wasStart, end: a.wasEnd },
          }
        : null,
  },
  async run(ctx, a) {
    const apps = ctx.apps;
    if (!apps) return fail("Calendar isn't connected.");
    const r =
      a.toolkit === "outlook"
        ? await apps.execute(
            ctx.claims.userId,
            "OUTLOOK_UPDATE_CALENDAR_EVENT",
            {
              user_id: "me",
              event_id: a.event_id,
              start_datetime: `${a.start}:00`,
              end_datetime: `${a.end}:00`,
              time_zone: a.timeZone,
            },
            a.account,
          )
        : await apps.execute(
            ctx.claims.userId,
            "GOOGLECALENDAR_PATCH_EVENT",
            {
              calendar_id: "primary",
              event_id: a.event_id,
              start_time: safeUtc(a.start, a.timeZone)?.toISOString(),
              end_time: safeUtc(a.end, a.timeZone)?.toISOString(),
              timezone: a.timeZone,
              send_updates: a.others.length > 0 ? "all" : "none",
            },
            a.account,
          );
    if (!r.ok) return fail(`Couldn't move the event: ${r.error}`);
    await weekChanged(ctx);
    return ok({ moved: true, id: a.event_id, title: a.title, when: describeTime(a) });
  },
});

export const calendarDeleteEvent = riftTool({
  name: "calendar_delete_event",
  description:
    "Remove one of the user's calendar events. If other people are on it, they're told it's cancelled, so the user approves first.",
  input: z.strictObject(EventRef),
  async prepare(ctx, args): Promise<Prepared<Found & { when: string }>> {
    const found = await findEvent(ctx, args);
    if (!found.ok) return found;
    const s = found.args.start;
    return {
      ok: true,
      args: { ...found.args, when: s ? formatLocal(s, ctx.timeZone) : "" },
    };
  },
  // Always asks (Adarsh, 2026-10-18): a delete has no undo, guests or not.
  policy: {
    ...echoesOutside(outward<Found & { when: string }>("calendar.delete_own", guestScope)),
    effect: "irreversible",
  },
  card: (a) => `🗑️ Remove “${a.title}” on ${a.when} from ${a.account}'s calendar?${guestLine(a)}`,
  // Listed on Home without Undo: putting it back would be a new event, not the same one.
  record: {
    summary: (a) => `Removed “${a.title}”${a.when ? ` on ${a.when}` : ""} from ${a.account}`,
  },
  async run(ctx, a) {
    const apps = ctx.apps;
    if (!apps) return fail("Calendar isn't connected.");
    const r =
      a.toolkit === "outlook"
        ? await apps.execute(
            ctx.claims.userId,
            "OUTLOOK_DELETE_CALENDAR_EVENT",
            { user_id: "me", event_id: a.event_id },
            a.account,
          )
        : await apps.execute(
            ctx.claims.userId,
            "GOOGLECALENDAR_DELETE_EVENT",
            {
              calendar_id: "primary",
              event_id: a.event_id,
              send_updates: a.others.length > 0 ? "all" : "none",
            },
            a.account,
          );
    if (!r.ok) return fail(`Couldn't remove the event: ${r.error}`);
    await weekChanged(ctx);
    return ok({ removed: true, id: a.event_id, title: a.title });
  },
});
