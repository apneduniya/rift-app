import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { connectedAccounts } from "./accounts.js";
import { app, id } from "./common.js";
import { households, users } from "./identity.js";

/**
 * Mail alerts and family tasks (ADR-0034). Otie checks each person's mailboxes every few minutes
 * (`mail_watch`), reads new mail once (`mail_alert_seen`), and turns mail that needs someone into
 * a task (`family_tasks`) for whoever handles that area in the family (`family_duties`), with a
 * message to them.
 *
 * Every table is system-only: RLS forced, no policies, no grants. Members reach them only through
 * `app_private` functions.
 */

/** The areas an alert or task is about; a parent sets who handles each (not `work`, `other`). */
export const TASK_AREAS = ["bills", "school", "health", "travel", "home", "work", "other"] as const;
export type TaskArea = (typeof TASK_AREAS)[number];
const AREAS_SQL = sql.raw(TASK_AREAS.map((a) => `'${a}'`).join(", "));

/** One row per person: whether their mail is watched, from when, and when it was last checked. */
export const mailWatch = app
  .table(
    "mail_watch",
    {
      userId: uuid("user_id")
        .primaryKey()
        .references(() => users.id, { onDelete: "cascade" }),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      /** The person's own choice (`mail_alerts_set`); on by default. */
      enabled: boolean("enabled").notNull().default(true),
      /** Mail received before this is never alerted (no backlog on connecting or turning on). */
      startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
      checkedAt: timestamp("checked_at", { withTimezone: true }),
      /** A sweep took it; another takes it only after 10 minutes (a run that died). */
      claimedAt: timestamp("claimed_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("mail_watch_checked_idx").on(t.checkedAt)],
  )
  .enableRLS();

/** An email a mail alert run read (or is reading): read once, whatever it held. */
export const mailAlertSeen = app
  .table(
    "mail_alert_seen",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      toolkit: text("toolkit").notNull(),
      /** The mailbox's label when read: its address, or a stand-in until that is known. */
      account: text("account").notNull(),
      /** The connection read: removing the mailbox deletes by it (and the tasks filed from it). */
      connectedAccountId: uuid("connected_account_id").references(() => connectedAccounts.id, {
        onDelete: "set null",
      }),
      messageId: text("message_id").notNull(),
      /** The mailbox was shared with the family as items when read (ADR-0019 sharing). */
      shared: boolean("shared").notNull().default(false),
      turnId: uuid("turn_id"),
      ref: text("ref"),
      /** A link to the email in its owner's mailbox, built by code from the message id. */
      link: text("link"),
      receivedAt: timestamp("received_at", { withTimezone: true }),
      /** `pending` while a run reads it, `done` after. */
      status: text("status").notNull().default("pending"),
      attempts: integer("attempts").notNull().default(1),
      takenAt: timestamp("taken_at", { withTimezone: true }).defaultNow(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("mail_alert_seen_uq").on(t.userId, t.toolkit, t.account, t.messageId),
      index("mail_alert_seen_turn_idx").on(t.turnId),
      index("mail_alert_seen_connection_idx").on(t.connectedAccountId),
      check("mail_alert_seen_status", sql`${t.status} in ('pending', 'done')`),
    ],
  )
  .enableRLS();

/** Who in the family handles an area ("bills go to Rahul"), set by a parent. */
export const familyDuties = app
  .table(
    "family_duties",
    {
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      area: text("area").notNull(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      setBy: uuid("set_by").references(() => users.id, { onDelete: "set null" }),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ columns: [t.householdId, t.area] }),
      check(
        "family_duties_area",
        sql`${t.area} in (${AREAS_SQL}) and ${t.area} not in ('work', 'other')`,
      ),
    ],
  )
  .enableRLS();

/**
 * A family task: from chat (`task_add`) or from mail (a mail alert). A private one is seen only
 * by `user_id`; the others by the family's parents, the assignee and whoever added it.
 */
export const familyTasks = app
  .table(
    "family_tasks",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      /** Who added it, or whose mail it came from. */
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      assigneeUserId: uuid("assignee_user_id").references(() => users.id, {
        onDelete: "set null",
      }),
      private: boolean("private").notNull().default(false),
      title: text("title").notNull(),
      area: text("area"),
      dueOn: date("due_on", { mode: "string" }),
      amount: numeric("amount", { precision: 14, scale: 2 }),
      currency: text("currency"),
      source: text("source").notNull(),
      /** The email it came from: removing the mailbox deletes the task with it. */
      mailSeenId: uuid("mail_seen_id").references(() => mailAlertSeen.id, { onDelete: "cascade" }),
      /** The mail alert run that filed it, and when its message was queued. */
      turnId: uuid("turn_id"),
      notifiedAt: timestamp("notified_at", { withTimezone: true }),
      doneAt: timestamp("done_at", { withTimezone: true }),
      doneBy: uuid("done_by").references(() => users.id, { onDelete: "set null" }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("family_tasks_household_idx").on(t.householdId, t.doneAt),
      index("family_tasks_turn_idx").on(t.turnId),
      uniqueIndex("family_tasks_mail_uq").on(t.mailSeenId),
      check("family_tasks_source", sql`${t.source} in ('chat', 'mail')`),
      check("family_tasks_area", sql`${t.area} is null or ${t.area} in (${AREAS_SQL})`),
      check("family_tasks_title", sql`length(${t.title}) between 1 and 120`),
      check(
        "family_tasks_money",
        sql`(${t.amount} is null) = (${t.currency} is null) and (${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$')`,
      ),
    ],
  )
  .enableRLS();
