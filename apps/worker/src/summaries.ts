import { DBOS } from "@dbos-inc/dbos-sdk";
import { firstOccurrence, uuidv7 } from "@rift/core";
import {
  DAILY_SUMMARY,
  dailySummariesToSync,
  type Database,
  mySummarySettings,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { template } from "@rift/templates";
import { and, asc, eq, ne } from "drizzle-orm";
import { cfg } from "./turn.js";

/**
 * The daily summary (MVP scope Part 1, Flow A step 9; ADR-0006 as built 2026-10-18): one routine
 * per person, from the `daily-summary` template, run in their household box on their own plan or
 * the family's shared one like any routine. The person's settings (on/off, time, "less") live on
 * their family membership and are changed by the portal and the gateway's "less" / "stop
 * summaries" replies; this sweep keeps the routine in step with them and with their time zone.
 */
const DAILY_RULE = "FREQ=DAILY";

/** Brings one person's summary routine in line with their settings. Idempotent. */
export async function syncDailySummary(db: Database, userId: string, now: Date): Promise<void> {
  const t = template(DAILY_SUMMARY);
  if (!t) throw new Error("daily-summary template missing");
  await withUser(db, userId, async (tx) => {
    const settings = await mySummarySettings(tx, userId);
    const [user] = await tx
      .select({ timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    if (!settings || !user) return;
    const R = schema.routines;
    const [existing] = await tx
      .select()
      .from(R)
      .where(and(eq(R.templateSlug, DAILY_SUMMARY), ne(R.status, "deleted")))
      .orderBy(asc(R.createdAt))
      .limit(1);
    const status = settings.dailySummary ? ("active" as const) : ("paused" as const);
    const unchanged =
      existing &&
      existing.status === status &&
      existing.scheduleAt === settings.summaryAt &&
      existing.timeZone === user.timeZone &&
      (status === "paused" || existing.nextRunAt !== null);
    if (unchanged) return;
    const values = {
      templateVersion: t.version,
      scheduleRrule: DAILY_RULE,
      scheduleAt: settings.summaryAt,
      timeZone: user.timeZone,
      nextRunAt:
        status === "active"
          ? firstOccurrence(DAILY_RULE, settings.summaryAt, user.timeZone, now)
          : null,
      manifest: t.manifest,
      status,
    };
    if (existing) {
      await tx.update(R).set(values).where(eq(R.id, existing.id));
      return;
    }
    await tx.insert(R).values({
      id: uuidv7(),
      userId,
      templateSlug: t.slug,
      name: t.name,
      mode: t.defaultMode,
      confirmedAt: now,
      ...values,
    });
  });
}

async function summarySyncSweepImpl(scheduledAt: Date): Promise<void> {
  const users = await DBOS.runStep(
    () => withSystem(cfg().db, (tx) => dailySummariesToSync(tx, 100)),
    { name: "dailySummariesToSync" },
  );
  for (const userId of users)
    await DBOS.runStep(() => syncDailySummary(cfg().db, userId, scheduledAt), {
      name: "syncDailySummary",
    });
}
export const summarySyncSweep = DBOS.registerWorkflow(summarySyncSweepImpl, {
  name: "summarySyncSweep",
});
