import { DBOS } from "@dbos-inc/dbos-sdk";
import { uuidv7 } from "@rift/core";
import { type Database, dueReminders, schema, withSystem, withUser } from "@rift/db";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { nextOccurrence } from "./recurrence.js";

let db: Database | undefined;
export function configureReminders(database: Database): void {
  db = database;
}
const database = (): Database => {
  if (!db) throw new Error("reminders not configured");
  return db;
};

/** How far ahead the sweep looks, so a reminder fires on its minute, not after it. */
const LOOKAHEAD_MS = 20_000;
const BATCH = 100;

/**
 * Sweeps due reminders every 30 seconds (DBOS schedule). Each reminder is sent once per due time:
 * the outbox key includes the due time, and the reminder moves on (next occurrence or `sent`) in
 * the same transaction.
 */
async function reminderSweepImpl(scheduledAt: Date): Promise<void> {
  const due = await DBOS.runStep(
    () =>
      withSystem(database(), (tx) =>
        dueReminders(tx, new Date(scheduledAt.getTime() + LOOKAHEAD_MS), BATCH),
      ),
    {
      name: "dueReminders",
    },
  );
  for (const r of due) {
    await DBOS.runStep(() => fireReminder(r.id, r.userId), { name: `fire:${r.id}` });
  }
}

export const reminderSweep = DBOS.registerWorkflow(reminderSweepImpl, { name: "reminderSweep" });

export async function fireReminder(
  reminderId: string,
  userId: string,
  now = new Date(),
): Promise<"sent" | "skipped"> {
  return withUser(database(), userId, async (tx) => {
    const R = schema.reminders;
    const [reminder] = await tx
      .select()
      .from(R)
      .where(and(eq(R.id, reminderId), eq(R.status, "scheduled")));
    if (!reminder) return "skipped";
    const [conversation] = await tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(isNotNull(schema.conversations.userId))
      .orderBy(desc(schema.conversations.lastMessageAt))
      .limit(1);
    if (!conversation) return "skipped"; // Never messaged Rift: reply-first means we can't reach them.

    await tx
      .insert(schema.outboxMessages)
      .values({
        id: uuidv7(),
        userId,
        conversationId: conversation.id,
        idempotencyKey: `reminder:${reminder.id}:${reminder.dueAt.toISOString()}`,
        payload: { text: `⏰ Reminder: ${reminder.text}` },
        proactive: true,
      })
      .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });

    const next = reminder.recurrence
      ? nextOccurrence(reminder.dueAt, reminder.recurrence, reminder.timeZone, now)
      : null;
    await tx
      .update(R)
      .set(next ? { dueAt: next } : { status: "sent" })
      .where(and(eq(R.id, reminder.id), eq(R.dueAt, reminder.dueAt)));
    return "sent";
  });
}
