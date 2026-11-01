import { DBOS } from "@dbos-inc/dbos-sdk";
import { boxesFromEnv, browserProviderFromEnv } from "@rift/box-runtime";
import { createDatabase } from "@rift/db";
import { grantTurnEnqueue } from "@rift/db/migrate";
import { pickSender } from "@rift/email";
import { boxSweep } from "./box-sweep.js";
import { startBrowserTasks } from "./browser-tasks.js";
import { configureReminders, reminderSweep } from "./reminders.js";
import { configureSetupReminders, setupReminderSweep } from "./setup-reminders.js";
import { profileScanSweep } from "./profile-scan.js";
import { routineSweep } from "./routines.js";
import { summarySyncSweep } from "./summaries.js";
import { configureWorker } from "./turn.js";
import { TURN_QUEUE, turnQueueOptions } from "./queues.js";
import { configureWeekSweep, jobsUrlFromEnv, weekSweep } from "./week-sweep.js";
import { schoolSweep } from "./school-sweep.js";
import { mailAlertSweep } from "./mail-alerts.js";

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
  // BOX_MODE: shared (developer's one box), local (a box per household here) or boat.
  boxes: boxesFromEnv(db, process.env),
  ...(devProvider === "claude" || devProvider === "codex" ? { devProvider } : {}),
  maxTurns: 12,
  // Sonnet for chat turns for now (Adarsh, 2026-10-12): faster replies than the plan's default Opus.
  model: process.env["WORKER_CLAUDE_MODEL"] ?? "sonnet",
  wallClockMs: 3 * 60_000,
  // Idle gap after which a tainted CLI session is rotated (ADR-0010 as built); default 30 min.
  ...(Number(process.env["SESSION_TAINT_IDLE_MINUTES"]) > 0
    ? { sessionTaintIdleMs: Number(process.env["SESSION_TAINT_IDLE_MINUTES"]) * 60_000 }
    : {}),
  ...(process.env["PUBLIC_URL"] && process.env["CONNECT_LINK_KEY"]
    ? { reconnect: { baseUrl: process.env["PUBLIC_URL"], key: process.env["CONNECT_LINK_KEY"] } }
    : {}),
});
configureReminders(db);
// Family Week refreshes and handover moves run as toolhost jobs (ADR-0022).
configureWeekSweep({
  db,
  jobsUrl: jobsUrlFromEnv(process.env),
  key: required("TURN_TOKEN_KEY"),
});

// Setup reminder emails (optional): need the portal's address, the unsubscribe link key and a
// sender — Resend with RESEND_API_KEY, else the dev outbox outside production.
const emailSender = pickSender({
  resendApiKey: process.env["RESEND_API_KEY"] || undefined,
  // Deployed (RIFT_ENV set): the real sender only, never the placeholder.
  from: process.env["RIFT_ENV"]
    ? required("EMAIL_FROM")
    : (process.env["EMAIL_FROM"] ?? "Otie <hello@otie.example.com>"),
  production: process.env["RIFT_ENV"] === "production",
  devOutboxDir: process.env["EMAIL_DEV_OUTBOX_DIR"] ?? null,
});
const publicUrl = process.env["PUBLIC_URL"]?.replace(/\/$/, "");
const linkKey = process.env["EMAIL_LINK_KEY"];
const setupReminders = Boolean(emailSender && publicUrl && linkKey && linkKey.length >= 32);
if (emailSender && publicUrl && linkKey && setupReminders)
  configureSetupReminders({ db, sender: emailSender, publicUrl, linkKey });

// School portal reads in short-lived browser VMs (ADR-0025); BROWSER_MODE=off leaves them queued.
const browserProvider = browserProviderFromEnv(process.env);
if (browserProvider) {
  const devOrigins = process.env["BROWSER_DEV_ORIGINS"];
  if (devOrigins && process.env["RIFT_ENV"] === "production")
    throw new Error("BROWSER_DEV_ORIGINS is for development only");
  startBrowserTasks(
    {
      db,
      provider: browserProvider,
      vaultUrl: required("VAULT_URL"),
      taskKey: required("VAULT_TASK_KEY"),
      publicUrl: required("PUBLIC_URL"),
      ...(devOrigins ? { devOrigins: JSON.parse(devOrigins) as Record<string, string> } : {}),
      log: (line) => process.stdout.write(`${line}\n`),
    },
    { concurrency: Number(process.env["BROWSER_CONCURRENCY"] ?? 2) },
  );
}

DBOS.setConfig({
  name: "rift",
  systemDatabaseUrl: required("DBOS_DATABASE_URL"),
  systemDatabaseSchemaName: "dbos",
});
await DBOS.launch();
// The portal enqueues turns as rift_app (ADR-0031): its narrow grants on the schema just migrated.
await grantTurnEnqueue(required("DBOS_DATABASE_URL"), "dbos");
await DBOS.registerQueue(TURN_QUEUE, turnQueueOptions(Number(process.env["BOX_CONCURRENCY"] ?? 5)));
await DBOS.applySchedules([
  { scheduleName: "reminder-sweep", workflowFn: reminderSweep, schedule: "*/30 * * * * *" },
  ...(setupReminders
    ? [
        {
          scheduleName: "setup-reminder-sweep",
          workflowFn: setupReminderSweep,
          schedule: "0 */15 * * * *",
        },
      ]
    : []),
  { scheduleName: "routine-sweep", workflowFn: routineSweep, schedule: "*/30 * * * * *" },
  { scheduleName: "summary-sync", workflowFn: summarySyncSweep, schedule: "15 * * * * *" },
  { scheduleName: "box-sweep", workflowFn: boxSweep, schedule: "0 * * * * *" },
  { scheduleName: "week-sweep", workflowFn: weekSweep, schedule: "15 * * * * *" },
  { scheduleName: "school-sweep", workflowFn: schoolSweep, schedule: "45 * * * * *" },
  // Mail alerts (ADR-0034): each person's mailboxes every 5 minutes. MAIL_ALERTS=off stops them.
  ...(process.env["MAIL_ALERTS"] === "off"
    ? []
    : [{ scheduleName: "mail-alert-sweep", workflowFn: mailAlertSweep, schedule: "30 * * * * *" }]),
  // Profile scans (ADR-0023): queued at sign-up, started once the person has their own plan.
  {
    scheduleName: "profile-scan-sweep",
    workflowFn: profileScanSweep,
    schedule: "*/15 * * * * *",
  },
]);
process.stdout.write(
  `worker running${setupReminders ? "" : " (setup reminder emails off: set PUBLIC_URL, EMAIL_LINK_KEY and RESEND_API_KEY)"}\n`,
);
