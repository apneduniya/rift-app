import { DBOS } from "@dbos-inc/dbos-sdk";
import { dueSchoolRefreshes, schoolMailParents, withSystem } from "@rift/db";
import { schoolMailRun } from "./school-mail.js";
import { runJob, weekSweepDeps } from "./week-sweep.js";

/**
 * The School page's background work (ADR-0024), every minute: families whose School pages are due
 * (someone asked, or once a day) get their calendar links read by a toolhost job (no model), then
 * each parent's new school mail is read on that parent's own plan (`schoolMailRun`, which makes
 * no model call when there is no new school mail). Claims last 10 minutes in the database, so a
 * failed job is picked up again later.
 */
const BATCH = 5;

async function schoolSweepImpl(scheduledAt: Date): Promise<void> {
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
    const parents = await DBOS.runStep(
      () => withSystem(db, (tx) => schoolMailParents(tx, householdId)),
      { name: `schoolMailParents:${householdId}` },
    );
    for (const p of parents)
      await DBOS.startWorkflow(schoolMailRun, {
        workflowID: `school-mail:${p.userId}:${scheduledAt.toISOString()}`,
      })(p.userId);
  }
}

export const schoolSweep = DBOS.registerWorkflow(schoolSweepImpl, { name: "schoolSweep" });
