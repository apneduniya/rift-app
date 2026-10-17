import { eq } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { householdMembers } from "./schema/index.js";

/**
 * A person's daily summary and quiet hours (ADR-0006 as built, 2026-10-18). The settings live on
 * their family membership; the worker keeps one `daily-summary` routine per person in step with
 * them (`daily_summaries_to_sync`), so the portal, the gateway's "less" / "stop summaries" replies
 * and Settings only ever change these columns.
 */
export const DAILY_SUMMARY = "daily-summary";

export type SummaryLevel = "full" | "less";

export interface SummarySettings {
  dailySummary: boolean;
  /** Local "HH:mm". */
  summaryAt: string;
  summaryLevel: SummaryLevel;
  quietStart: string | null;
  quietEnd: string | null;
  emailBackup: boolean;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isHhMm = (s: string): boolean => HHMM.test(s);

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Whether local time `at` ("HH:mm") is within quiet hours `start`–`end` (end exclusive; may wrap). */
export function inQuietHours(at: string, start: string | null, end: string | null): boolean {
  if (!start || !end || !isHhMm(at) || !isHhMm(start) || !isHhMm(end)) return false;
  const t = minutes(at);
  const s = minutes(start);
  const e = minutes(end);
  return s < e ? t >= s && t < e : t >= s || t < e;
}

/** The current user's settings (call inside `withUser`); null if they aren't in a family. */
export async function mySummarySettings(tx: Tx, userId: string): Promise<SummarySettings | null> {
  const M = householdMembers;
  const [row] = await tx
    .select({
      dailySummary: M.dailySummary,
      summaryAt: M.summaryAt,
      summaryLevel: M.summaryLevel,
      quietStart: M.quietStart,
      quietEnd: M.quietEnd,
      emailBackup: M.emailBackup,
    })
    .from(M)
    .where(eq(M.userId, userId));
  return row ?? null;
}

/** Changes the current user's own settings; false if they aren't in a family. */
export async function setSummarySettings(
  tx: Tx,
  userId: string,
  patch: Partial<SummarySettings>,
): Promise<boolean> {
  if (Object.keys(patch).length === 0) return (await mySummarySettings(tx, userId)) !== null;
  const r = await tx
    .update(householdMembers)
    .set(patch)
    .where(eq(householdMembers.userId, userId))
    .returning({ id: householdMembers.id });
  return r.length > 0;
}
