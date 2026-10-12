import { DBOS } from "@dbos-inc/dbos-sdk";
import {
  claimEmailSend,
  type Database,
  type DueSetupReminder,
  dueSetupReminders,
  finishEmailSend,
  withSystem,
  withUser,
} from "@rift/db";
import { type EmailSender, setupReminderEmail, unsubscribeUrl } from "@rift/email";

/**
 * Setup reminder emails (ADR-0015 §2a as built): accounts that stopped setting up get one email
 * 24 hours after their last setup activity and one at 72 hours, then nothing. The link goes to
 * sign-in, which resumes setup; "Stop reminders" is a one-click unsubscribe (RFC 8058).
 */
export interface SetupReminderDeps {
  db: Database;
  sender: EmailSender;
  publicUrl: string;
  linkKey: string;
}

let deps: SetupReminderDeps | undefined;
export function configureSetupReminders(d: SetupReminderDeps): void {
  deps = d;
}
const need = (): SetupReminderDeps => {
  if (!deps) throw new Error("setup reminders not configured");
  return deps;
};

const BATCH = 50;

async function setupReminderSweepImpl(): Promise<void> {
  const due = await DBOS.runStep(
    () => withSystem(need().db, (tx) => dueSetupReminders(tx, BATCH)),
    { name: "dueSetupReminders" },
  );
  for (const r of due) {
    try {
      await DBOS.runStep(() => sendSetupReminder(r), {
        name: `setupReminder:${r.userId}:${r.seq}`,
        retriesAllowed: true,
        maxAttempts: 3,
      });
    } catch {
      // Left claimed but unsent: the next sweep tries again. One failure doesn't stop the rest.
    }
  }
}

export const setupReminderSweep = DBOS.registerWorkflow(setupReminderSweepImpl, {
  name: "setupReminderSweep",
});

/**
 * Sends one reminder at most once: the send is claimed in `email_sends` first and stamped after;
 * the provider's idempotency key covers a crash between the two.
 */
export async function sendSetupReminder(r: DueSetupReminder): Promise<"sent" | "skipped"> {
  const { db, sender, publicUrl, linkKey } = need();
  const kind = `setup_reminder_${r.seq}`;
  if (!(await withUser(db, r.userId, (tx) => claimEmailSend(tx, r.userId, kind)))) return "skipped";
  const message = setupReminderEmail({
    to: r.email,
    firstName: r.displayName?.split(" ")[0] ?? null,
    resumeUrl: `${publicUrl}/signin`,
    unsubscribeUrl: unsubscribeUrl(publicUrl, r.userId, linkKey),
    seq: r.seq,
  });
  const { id } = await sender.send({ ...message, idempotencyKey: `${kind}/${r.userId}` });
  await withUser(db, r.userId, (tx) => finishEmailSend(tx, r.userId, kind, id));
  return "sent";
}
