import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  index,
  integer,
  jsonb,
  pgPolicy,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id, timestamps } from "./common.js";
import { users } from "./identity.js";

/** How much a routine may do without the user (ADR-0010 §3). */
export const routineMode = app.enum("routine_mode", ["do_it", "draft_for_me", "just_tell_me"]);
export const routineStatus = app.enum("routine_status", [
  "proposed",
  "active",
  "paused",
  "deleted",
]);
export const runOutcome = app.enum("run_outcome", [
  "nothing_to_report",
  "result",
  "blocked",
  "interrupted",
  "failed",
]);

const ownerOnly = (userId: AnyPgColumn) => [
  pgPolicy("owner_all", {
    for: "all",
    using: sql`${userId} = ${currentUserId}`,
    withCheck: sql`${userId} = ${currentUserId}`,
  }),
];

/**
 * A routine: the user's copy of a template (updates-and-pages §3.5). Schedules use the reminder
 * engine's RRULE + local time + zone, and `next_run_at` drives the sweep.
 */
export const routines = app
  .table(
    "routines",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      templateSlug: text("template_slug").notNull(),
      templateVersion: integer("template_version").notNull(),
      name: text("name").notNull(),
      instructions: text("instructions"),
      scheduleRrule: text("schedule_rrule"),
      /** Local wall-clock "HH:mm". */
      scheduleAt: text("schedule_at"),
      timeZone: text("time_zone").notNull(),
      nextRunAt: timestamp("next_run_at", { withTimezone: true }),
      mode: routineMode("mode").notNull().default("do_it"),
      /** The capability manifest the user confirmed (ADR-0010 §3). */
      manifest: jsonb("manifest").notNull(),
      status: routineStatus("status").notNull().default("proposed"),
      confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
      createdByTurn: uuid("created_by_turn"),
      ...timestamps,
    },
    (t) => [index("routines_due_idx").on(t.status, t.nextRunAt), ...ownerOnly(t.userId)],
  )
  .enableRLS();

/** One run per routine per due time; never edited once finished. */
export const routineRuns = app
  .table(
    "routine_runs",
    {
      id: id(),
      routineId: uuid("routine_id")
        .notNull()
        .references(() => routines.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
      templateVersion: integer("template_version").notNull(),
      turnId: uuid("turn_id"),
      outcome: runOutcome("outcome"),
      urgency: text("urgency"),
      reason: text("reason"),
      /** ResultDoc (@rift/core). Cleared after 90 days; outcome and metadata kept. */
      result: jsonb("result"),
      needsOk: jsonb("needs_ok").notNull().default([]),
      dataClasses: text("data_classes")
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      deliveredMessageId: uuid("delivered_message_id"),
      gateDecision: text("gate_decision"),
      expiresAt: timestamp("expires_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("routine_runs_once_uq").on(t.routineId, t.scheduledFor),
      index("routine_runs_turn_idx").on(t.turnId),
      ...ownerOnly(t.userId),
    ],
  )
  .enableRLS();

/**
 * A private web page rendered from a ResultDoc (updates-and-pages §3.9). Only the SHA-256 of the
 * link token is stored; the token itself is never kept.
 */
export const pages = app
  .table(
    "pages",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      tokenHash: text("token_hash").notNull(),
      runId: uuid("run_id").references(() => routineRuns.id, { onDelete: "set null" }),
      doc: jsonb("doc").notNull(),
      title: text("title").notNull(),
      dataClasses: text("data_classes")
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
      viewCount: integer("view_count").notNull().default(0),
      lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [uniqueIndex("pages_token_uq").on(t.tokenHash), ...ownerOnly(t.userId)],
  )
  .enableRLS();
