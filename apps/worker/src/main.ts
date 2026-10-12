import { DBOS } from "@dbos-inc/dbos-sdk";
import { createDatabase } from "@rift/db";
import { configureReminders, reminderSweep } from "./reminders.js";
import { routineSweep } from "./routines.js";
import { configureWorker } from "./turn.js";
import { TURN_QUEUE, turnQueueOptions } from "./queues.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const { db } = createDatabase(required("DATABASE_URL"));
const devProvider = process.env["WORKER_DEV_PROVIDER"];
configureWorker({
  db,
  turnTokenKey: required("TURN_TOKEN_KEY"),
  toolhostUrl: required("TOOLHOST_MCP_URL"),
  box: { url: required("BOX_AGENT_URL"), token: required("BOX_AGENT_TOKEN") },
  workspaceRoot: required("BOX_WORKSPACE_ROOT"),
  ...(devProvider === "claude" || devProvider === "codex" ? { devProvider } : {}),
  maxTurns: 12,
  // Sonnet for chat turns for now (Adarsh, 2026-10-12): faster replies than the plan's default Opus.
  model: process.env["WORKER_CLAUDE_MODEL"] ?? "sonnet",
  wallClockMs: 3 * 60_000,
});
configureReminders(db);
DBOS.setConfig({
  name: "rift",
  systemDatabaseUrl: required("DBOS_DATABASE_URL"),
  systemDatabaseSchemaName: "dbos",
});
await DBOS.launch();
await DBOS.registerQueue(TURN_QUEUE, turnQueueOptions(Number(process.env["BOX_CONCURRENCY"] ?? 5)));
await DBOS.applySchedules([
  { scheduleName: "reminder-sweep", workflowFn: reminderSweep, schedule: "*/30 * * * * *" },
  { scheduleName: "routine-sweep", workflowFn: routineSweep, schedule: "*/30 * * * * *" },
]);
process.stdout.write("worker running\n");
