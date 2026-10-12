import { sql } from "drizzle-orm";
import { index, pgPolicy, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { app, currentUserId, id } from "./common.js";
import { users } from "./identity.js";

/**
 * Emails Rift sent a user that must not repeat (setup reminders: `setup_reminder_1` at 24 h,
 * `setup_reminder_2` at 72 h). A row is claimed before sending and stamped `sent_at` after, so a
 * failed send is retried and a sent one never repeats (one row per user and kind).
 */
export const emailSends = app
  .table(
    "email_sends",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      kind: text("kind").notNull(),
      providerMessageId: text("provider_message_id"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      sentAt: timestamp("sent_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("email_sends_user_kind_uq").on(t.userId, t.kind),
      pgPolicy("email_sends_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("email_sends_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("email_sends_owner_update", {
        for: "update",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/**
 * Addresses that bounced hard, complained or that Resend suppresses (from its signed webhook).
 * Reminder emails skip them. System-only: written by `app_private.suppress_email`.
 */
export const emailSuppressions = app
  .table(
    "email_suppressions",
    {
      email: text("email").primaryKey(),
      reason: text("reason").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("email_suppressions_created_idx").on(t.createdAt)],
  )
  .enableRLS();
