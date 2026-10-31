import "server-only";
import { firstOccurrence, uuidv7 } from "@rift/core";
import {
  DAILY_SUMMARY,
  type Database,
  inQuietHours,
  mySummarySettings,
  schema,
  setSummarySettings,
  withUser,
} from "@rift/db";
import { SUGGESTED, template } from "@rift/templates";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { userTimeZone } from "./activity";
import { foundFor, suggestionReason } from "./suggest";

/**
 * Automations (MVP scope Part 6 C): the scheduled jobs that run on the person's AI plan, with
 * on/off, schedule and last run; add from the template suggestions, edit the time, remove. The
 * daily summary is one of them, but its source of truth is the person's settings (the worker
 * keeps its routine in step), so changes to it go there.
 */
export const DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
export type Day = (typeof DAYS)[number];
const DAY_NAMES: Record<Day, string> = {
  MO: "Mondays",
  TU: "Tuesdays",
  WE: "Wednesdays",
  TH: "Thursdays",
  FR: "Fridays",
  SA: "Saturdays",
  SU: "Sundays",
};

export interface Automation {
  /** Routine id, or "daily-summary" for the summary (it may not have a routine yet). */
  id: string;
  name: string;
  description: string;
  on: boolean;
  /** Local "HH:mm". */
  at: string;
  /** Weekly routines: the day; null = every day. */
  day: Day | null;
  schedule: string;
  /** `reason`: for a blocked run, what the person must do (the run's own words). */
  lastRun: { at: Date; outcome: string | null; reason: string | null } | null;
  managed: boolean;
}

export interface Suggestion {
  slug: string;
  name: string;
  description: string;
  schedule: string;
  /** Why it fits this person ("I saw bills in your mail."); null: offered, but no reason seen. */
  reason: string | null;
}

export function clock(at: string): string {
  const [h = 0, m = 0] = at.split(":").map(Number);
  const suffix = h < 12 ? "am" : "pm";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function dayOf(rrule: string | null): Day | null {
  const m = /BYDAY=([A-Z]{2})(?:;|$)/.exec(rrule ?? "");
  return m && (DAYS as readonly string[]).includes(m[1] ?? "") ? (m[1] as Day) : null;
}

export function describeSchedule(rrule: string | null, at: string): string {
  const day = dayOf(rrule);
  return day ? `${DAY_NAMES[day]} at ${clock(at)}` : `Every day at ${clock(at)}`;
}

const OUTCOME: Record<string, string> = {
  result: "Sent",
  nothing_to_report: "Nothing to send",
  blocked: "Couldn't run",
  interrupted: "Didn't finish",
  failed: "Didn't finish",
};
export const outcomeLabel = (o: string | null) => (o ? (OUTCOME[o] ?? o) : "Running");

export async function listAutomations(
  db: Database,
  userId: string,
): Promise<{ automations: Automation[]; suggestions: Suggestion[] }> {
  return withUser(db, userId, async (tx) => {
    const R = schema.routines;
    const rows = await tx
      .select()
      .from(R)
      .where(and(eq(R.userId, userId), ne(R.status, "deleted")))
      .orderBy(R.createdAt);
    const ids = rows.map((r) => r.id);
    const runs = ids.length
      ? await tx
          .select({
            routineId: schema.routineRuns.routineId,
            at: schema.routineRuns.scheduledFor,
            outcome: schema.routineRuns.outcome,
            reason: schema.routineRuns.reason,
          })
          .from(schema.routineRuns)
          .where(inArray(schema.routineRuns.routineId, ids))
          .orderBy(desc(schema.routineRuns.scheduledFor))
      : [];
    const last = new Map<string, { at: Date; outcome: string | null; reason: string | null }>();
    for (const run of runs) if (!last.has(run.routineId)) last.set(run.routineId, run);

    const automations: Automation[] = [];
    const settings = await mySummarySettings(tx, userId);
    const daily = template(DAILY_SUMMARY);
    if (settings && daily) {
      const routine = rows.find((r) => r.templateSlug === DAILY_SUMMARY);
      automations.push({
        id: DAILY_SUMMARY,
        name: daily.name,
        description: daily.summary,
        on: settings.dailySummary,
        at: settings.summaryAt,
        day: null,
        schedule: describeSchedule(null, settings.summaryAt),
        lastRun: routine ? (last.get(routine.id) ?? null) : null,
        managed: true,
      });
    }
    for (const r of rows) {
      const t = template(r.templateSlug);
      if (t?.managed) continue;
      const at = r.scheduleAt ?? t?.trigger.at ?? "08:00";
      automations.push({
        id: r.id,
        name: r.name,
        description: r.instructions ?? t?.summary ?? "",
        on: r.status === "active",
        at,
        day: dayOf(r.scheduleRrule),
        schedule: describeSchedule(r.scheduleRrule, at),
        lastRun: last.get(r.id) ?? null,
        managed: false,
      });
    }
    const have = new Set(rows.map((r) => r.templateSlug));
    const found = await foundFor(tx);
    const suggestions = SUGGESTED.filter((t) => t.slug !== "custom" && !have.has(t.slug)).map(
      (t) => ({
        slug: t.slug,
        name: t.name,
        description: t.summary,
        schedule: describeSchedule(t.trigger.rrule, t.trigger.at),
        reason: suggestionReason(t.slug, found) ?? null,
      }),
    );
    return { automations, suggestions };
  });
}

const timeZoneOf = userTimeZone;

/** Adds a suggested routine (v1 templates only read and report to the person, so it starts on). */
export async function addAutomation(
  db: Database,
  userId: string,
  slug: string,
  now: Date,
): Promise<boolean> {
  const t = SUGGESTED.find((s) => s.slug === slug && s.slug !== "custom");
  if (!t) return false;
  const timeZone = await timeZoneOf(db, userId);
  const next = firstOccurrence(t.trigger.rrule, t.trigger.at, timeZone, now);
  await withUser(db, userId, (tx) =>
    tx.insert(schema.routines).values({
      id: uuidv7(),
      userId,
      templateSlug: t.slug,
      templateVersion: t.version,
      name: t.name,
      scheduleRrule: t.trigger.rrule,
      scheduleAt: t.trigger.at,
      timeZone,
      nextRunAt: next,
      mode: t.defaultMode,
      manifest: t.manifest,
      status: "active",
      confirmedAt: now,
    }),
  );
  return true;
}

async function ownRoutine(db: Database, userId: string, id: string) {
  const [r] = await withUser(db, userId, (tx) =>
    tx
      .select()
      .from(schema.routines)
      .where(and(eq(schema.routines.id, id), ne(schema.routines.status, "deleted"))),
  );
  return r && !template(r.templateSlug)?.managed ? r : null;
}

/** On or off. The summary's switch is its setting; the worker pauses or resumes its routine. */
export async function setAutomationOn(
  db: Database,
  userId: string,
  id: string,
  on: boolean,
  now: Date,
): Promise<boolean> {
  if (id === DAILY_SUMMARY)
    return withUser(db, userId, (tx) => setSummarySettings(tx, userId, { dailySummary: on }));
  const r = await ownRoutine(db, userId, id);
  if (!r) return false;
  const next = on
    ? firstOccurrence(r.scheduleRrule ?? "FREQ=DAILY", r.scheduleAt ?? "08:00", r.timeZone, now)
    : r.nextRunAt;
  await withUser(db, userId, (tx) =>
    tx
      .update(schema.routines)
      .set({ status: on ? "active" : "paused", nextRunAt: next })
      .where(eq(schema.routines.id, r.id)),
  );
  return true;
}

/** A new time (and, for a weekly routine, day), from the person's own time zone. */
export async function editAutomation(
  db: Database,
  userId: string,
  id: string,
  input: { at: string; day: Day | null },
  now: Date,
): Promise<boolean | "quiet_hours"> {
  if (id === DAILY_SUMMARY)
    return withUser(db, userId, async (tx) => {
      const s = await mySummarySettings(tx, userId);
      if (s && inQuietHours(input.at, s.quietStart, s.quietEnd)) return "quiet_hours" as const;
      return setSummarySettings(tx, userId, { summaryAt: input.at });
    });
  const r = await ownRoutine(db, userId, id);
  if (!r) return false;
  const weekly = dayOf(r.scheduleRrule) !== null || r.scheduleRrule?.startsWith("FREQ=WEEKLY");
  const rrule =
    weekly && input.day ? `FREQ=WEEKLY;BYDAY=${input.day}` : (r.scheduleRrule ?? "FREQ=DAILY");
  const timeZone = await timeZoneOf(db, userId);
  const next = firstOccurrence(rrule, input.at, timeZone, now);
  if (!next) return false;
  await withUser(db, userId, (tx) =>
    tx
      .update(schema.routines)
      .set({
        scheduleRrule: rrule,
        scheduleAt: input.at,
        timeZone,
        nextRunAt: r.status === "active" ? next : r.nextRunAt,
      })
      .where(eq(schema.routines.id, r.id)),
  );
  return true;
}

/** Removes a routine. The summary can't be removed, only turned off. */
export async function removeAutomation(db: Database, userId: string, id: string): Promise<boolean> {
  if (id === DAILY_SUMMARY)
    return withUser(db, userId, (tx) => setSummarySettings(tx, userId, { dailySummary: false }));
  const r = await ownRoutine(db, userId, id);
  if (!r) return false;
  await withUser(db, userId, (tx) =>
    tx
      .update(schema.routines)
      .set({ status: "deleted", nextRunAt: null })
      .where(eq(schema.routines.id, r.id)),
  );
  return true;
}

/**
 * Where "Fix it" goes for a run that didn't work (integration doc §4.8 U2). Only when the cause is
 * certain from the person's own state: their AI plan is signed out or missing (every run needs it),
 * or, for a blocked run, one of their accounts needs signing in again. The run's own reason is
 * model-written text, so it is shown as text and never used to pick a link.
 */
export function fixTarget(
  outcome: string | null,
  state: { planNeedsYou: boolean; accountNeedsYou: boolean },
): string | null {
  if (outcome !== "blocked" && outcome !== "failed" && outcome !== "interrupted") return null;
  if (state.planNeedsYou) return "/connections";
  if (outcome === "blocked" && state.accountNeedsYou) return "/connections";
  return null;
}

/** What "Fix it" needs to know: is a plan or an account of theirs waiting for a sign-in? */
export async function needsYou(
  db: Database,
  userId: string,
): Promise<{ planNeedsYou: boolean; accountNeedsYou: boolean }> {
  return withUser(db, userId, async (tx) => {
    const plans = await tx
      .select({ owner: schema.aiPlans.ownerUserId, status: schema.aiPlans.status })
      .from(schema.aiPlans)
      .where(ne(schema.aiPlans.status, "removed"));
    const accounts = await tx
      .select({ status: schema.connectedAccounts.status })
      .from(schema.connectedAccounts)
      .where(eq(schema.connectedAccounts.userId, userId));
    const usable = plans.some((p) => p.status === "connected");
    const signedOut = plans.some((p) => p.owner === userId && p.status === "signed_out");
    return {
      planNeedsYou: !usable || signedOut,
      accountNeedsYou: accounts.some((a) => a.status !== "ok"),
    };
  });
}
