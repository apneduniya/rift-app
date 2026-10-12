import { uuidv7 } from "@rift/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { emailSends } from "./schema/email.js";

export interface DueSetupReminder {
  userId: string;
  email: string;
  displayName: string | null;
  seq: 1 | 2;
}

/** Worker: setup reminders due now, across users (`app_private.due_setup_reminders`). */
export async function dueSetupReminders(tx: Tx, limit: number): Promise<DueSetupReminder[]> {
  const r = await tx.execute(sql`select * from app_private.due_setup_reminders(${limit})`);
  return r.rows.map((row) => ({
    userId: row["user_id"] as string,
    email: row["email"] as string,
    displayName: (row["display_name"] as string | null) ?? null,
    seq: row["seq"] === 2 ? 2 : 1,
  }));
}

/**
 * Claims one email for the current user (call inside `withUser`) before sending. Returns false
 * if it was already sent; a claimed but unsent one can be claimed again (retry).
 */
export async function claimEmailSend(tx: Tx, userId: string, kind: string): Promise<boolean> {
  await tx
    .insert(emailSends)
    .values({ id: uuidv7(), userId, kind })
    .onConflictDoNothing({ target: [emailSends.userId, emailSends.kind] });
  const [row] = await tx
    .select({ sentAt: emailSends.sentAt })
    .from(emailSends)
    .where(and(eq(emailSends.userId, userId), eq(emailSends.kind, kind)));
  return row !== undefined && row.sentAt === null;
}

/** Marks a claimed email sent (call inside `withUser`). */
export async function finishEmailSend(
  tx: Tx,
  userId: string,
  kind: string,
  providerMessageId: string,
): Promise<void> {
  await tx
    .update(emailSends)
    .set({ sentAt: new Date(), providerMessageId })
    .where(
      and(eq(emailSends.userId, userId), eq(emailSends.kind, kind), isNull(emailSends.sentAt)),
    );
}

/** "Stop reminders" for a user whose signed unsubscribe link was verified. False if unknown. */
export async function stopSetupReminders(tx: Tx, userId: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.stop_setup_reminders(${userId}::uuid) as ok`);
  return r.rows[0]?.["ok"] === true;
}

/** Resend webhook: this address bounced hard, complained or is suppressed. */
export async function suppressEmail(
  tx: Tx,
  email: string,
  reason: "bounce" | "complaint" | "suppressed",
): Promise<void> {
  await tx.execute(sql`select app_private.suppress_email(${email}, ${reason})`);
}
