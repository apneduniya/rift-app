import { DBOS } from "@dbos-inc/dbos-sdk";
import { type Database, dueHandoverSyncs, dueWeekRefreshes, withSystem } from "@rift/db";
import { type ServiceJob, signServiceToken } from "@rift/tools";

/**
 * Family Week's background work (ADR-0022), every minute: families whose week is due a refresh
 * (asked for, or every 15 minutes while someone in the family is active) and accepted handovers
 * whose calendar move hasn't run. Each is a job on the toolhost, the only service that calls
 * Composio (ADR-0019 §3); no model is involved. Claims last a few minutes in the database, so a
 * job that fails is picked up again by a later sweep.
 */
export interface WeekSweepDeps {
  db: Database;
  /** The toolhost's jobs endpoint, e.g. http://127.0.0.1:4700/jobs. */
  jobsUrl: string;
  key: string;
}

let deps: WeekSweepDeps | undefined;
export function configureWeekSweep(d: WeekSweepDeps): void {
  deps = d;
}
export const weekSweepDeps = (): WeekSweepDeps => {
  if (!deps) throw new Error("week sweep not configured");
  return deps;
};

/** The toolhost's `/jobs` next to its MCP endpoint. */
export const jobsUrlFrom = (mcpUrl: string): string => new URL("/jobs", mcpUrl).toString();

/**
 * Where the worker sends jobs: `TOOLHOST_JOBS_URL`, else `/jobs` next to `TOOLHOST_MCP_URL`. On
 * Boat the MCP URL is the toolhost's public HTTPS host (boxes call it from outside), which serves
 * only `/mcp`; the jobs then go to the toolhost on the internal network instead.
 */
export function jobsUrlFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  const jobs = env["TOOLHOST_JOBS_URL"];
  if (jobs) return new URL(jobs).toString();
  const mcp = env["TOOLHOST_MCP_URL"];
  if (!mcp) throw new Error("TOOLHOST_MCP_URL is not set");
  return jobsUrlFrom(mcp);
}

const BATCH = 5;

/** Runs one job on the toolhost; throws on anything but 200 so the step can retry. */
export async function runJob(
  job: ServiceJob,
  d: WeekSweepDeps = weekSweepDeps(),
  timeoutMs = 120_000,
): Promise<unknown> {
  const token = await signServiceToken(job, d.key);
  const r = await fetch(d.jobsUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`toolhost job ${job.job} failed: ${r.status}`);
  return r.json();
}

async function weekSweepImpl(_scheduledAt: Date): Promise<void> {
  const { db } = weekSweepDeps();
  const families = await DBOS.runStep(() => withSystem(db, (tx) => dueWeekRefreshes(tx, BATCH)), {
    name: "dueWeekRefreshes",
  });
  const handovers = await DBOS.runStep(() => withSystem(db, (tx) => dueHandoverSyncs(tx, BATCH)), {
    name: "dueHandoverSyncs",
  });
  const jobs: Array<Extract<ServiceJob, { job: "week_refresh" | "week_handover" }>> = [
    ...families.map((householdId) => ({ job: "week_refresh" as const, householdId })),
    ...handovers.map((handoverId) => ({ job: "week_handover" as const, handoverId })),
  ];
  for (const job of jobs) {
    try {
      await DBOS.runStep(() => runJob(job), {
        name: `${job.job}:${"householdId" in job ? job.householdId : job.handoverId}`,
        // A refresh can simply run again; a calendar move must never run twice.
        retriesAllowed: job.job === "week_refresh",
        maxAttempts: 2,
      });
    } catch {
      // Still claimed: a later sweep takes it again once the claim lapses. One failure doesn't
      // stop the rest.
    }
  }
}

export const weekSweep = DBOS.registerWorkflow(weekSweepImpl, { name: "weekSweep" });
