import { DAILY_SUMMARY, type Database, schema, setSummarySettings, withUser } from "@rift/db";
import { and, eq, gt, isNotNull } from "drizzle-orm";

/**
 * "less" and "stop summaries" (Flow A step 9: "I send one summary at 6pm. Reply 'less' if it is
 * too much"): deterministic replies in the person's own chat, with no model call and no box wake,
 * like the "page" shortcut. "stop summaries" (and close variants) always turns the summary off; a
 * bare "less" counts only right after a summary (one sent in the last 3 days), so the word in any
 * other conversation still goes to the agent. Returns the reply, or null to carry on as usual.
 */
const STOP =
  /^(please )?(stop|no more|turn off|switch off|pause)( the| my| your)?( daily| evening| 6 ?pm)? summar(y|ies)( please)?[.!]?$/i;
const LESS = /^(less|less please)[.!]?$/i;

export type SummaryShortcut = "stop" | "less";

export function summaryShortcut(text: string): SummaryShortcut | null {
  const t = text.trim().replace(/\s+/g, " ");
  if (STOP.test(t)) return "stop";
  if (LESS.test(t)) return "less";
  return null;
}

export async function answerSummaryShortcut(
  db: Database,
  userId: string,
  text: string,
  settingsUrl: string,
  now = new Date(),
): Promise<string | null> {
  const kind = summaryShortcut(text);
  if (!kind) return null;
  return withUser(db, userId, async (tx) => {
    if (kind === "less") {
      const RR = schema.routineRuns;
      const [recent] = await tx
        .select({ id: RR.id })
        .from(RR)
        .innerJoin(schema.routines, eq(schema.routines.id, RR.routineId))
        .where(
          and(
            eq(schema.routines.templateSlug, DAILY_SUMMARY),
            isNotNull(RR.deliveredMessageId),
            gt(RR.scheduledFor, new Date(now.getTime() - 3 * 86_400_000)),
          ),
        )
        .limit(1);
      if (!recent) return null;
      if (!(await setSummarySettings(tx, userId, { summaryLevel: "less" }))) return null;
      return `OK, shorter summaries from now on, and only when something needs you. Reply "stop summaries" to turn them off, or change it in Settings: ${settingsUrl}`;
    }
    if (!(await setSummarySettings(tx, userId, { dailySummary: false }))) return null;
    return `OK, no more daily summaries. Turn them back on any time in Settings: ${settingsUrl}`;
  });
}
