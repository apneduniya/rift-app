import { DBOS } from "@dbos-inc/dbos-sdk";
import { dueSchoolRefreshes, withSystem } from "@rift/db";
import { runJob, weekSweepDeps } from "./week-sweep.js";

/**
 * The School page's background work (ADR-0023), every minute: families whose School pages are due
 * (someone asked, or once a day) get their calendar links read by a toolhost job (no model).
 * Claims last 10 minutes in the database, so a failed job is picked up again later.
 */
const BATCH = 5;

async function schoolSweepImpl(_scheduledAt: Date): Promise<void> {
  const { db } = weekSweepDeps();
  const families = await DBOS.runStep(() => withSystem(db, (tx) => dueSchoolRefreshes(tx, BATCH)), {
    name: "dueSchoolRefreshes",
  });
  for (const householdId of families) {
    try {
      await DBOS.runStep(() => runJob({ job: "school_refresh", householdId }), {
        name: `school_refresh:${householdId}`,
        retriesAllowed: true,
        maxAttempts: 2,
      });
    } catch {
      // Still claimed: a later sweep takes it again once the claim lapses.
    }
  }
}

export const schoolSweep = DBOS.registerWorkflow(schoolSweepImpl, { name: "schoolSweep" });
