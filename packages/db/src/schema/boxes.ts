import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, id, timestamps } from "./common.js";
import { households } from "./identity.js";

export const boxStatus = app.enum("box_status", [
  "new",
  "running",
  "stopped",
  "error",
  "destroyed",
]);

/**
 * One agent box per household (ADR-0016 §1a, decided 2026-10-17): the substrate's machine that
 * holds every member's own CLI sign-in and folder. `driver` names the box provider (`local`,
 * `boat`, …); `external_id` is that provider's machine id. `endpoint` is the box agent's base URL
 * without secrets; `secret_envelope` is an `@rift/crypto` envelope (bound to this row's id) of the
 * box agent token and any route token the provider needs. System-only: RLS forced, no policies, no
 * table grants; reached through the `box_*` functions.
 */
export const boxes = app
  .table(
    "boxes",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      driver: text("driver").notNull(),
      externalId: text("external_id"),
      status: boxStatus("status").notNull().default("new"),
      endpoint: text("endpoint"),
      workspaceRoot: text("workspace_root"),
      secretEnvelope: text("secret_envelope").notNull(),
      lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
      /**
       * Dynamic sizing (ADR-0016, 2026-10-18): the provider-neutral size class of the last start
       * (`small`, `standard`, `large`); null before the first start that chose one.
       */
      sizeClass: text("size_class"),
      /** The last stop-to-resize; at most one per box per 10 minutes. */
      resizedAt: timestamp("resized_at", { withTimezone: true }),
      /** The last run, from the box agent's `/metrics`: class, peak memory, OOM kills. No PII. */
      usageClass: text("usage_class"),
      usagePeakBytes: bigint("usage_peak_bytes", { mode: "number" }),
      usageOomKills: integer("usage_oom_kills"),
      /** Runs in a row at `standard` or above with an OOM kill. */
      usageOomStreak: integer("usage_oom_streak").notNull().default(0),
      usageAt: timestamp("usage_at", { withTimezone: true }),
      /**
       * Its family closed (ADR-0021 as built): the box manager deletes it through the provider,
       * retried with backoff, then marks the row `destroyed`. Attempts and the last error (a code,
       * never a URL) stay here for operators.
       */
      destroyRequestedAt: timestamp("destroy_requested_at", { withTimezone: true }),
      destroyAttempts: integer("destroy_attempts").notNull().default(0),
      destroyLastAttemptAt: timestamp("destroy_last_attempt_at", { withTimezone: true }),
      destroyError: text("destroy_error"),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("boxes_one_live_per_household_uq")
        .on(t.householdId)
        .where(sql`${t.status} <> 'destroyed'`),
      index("boxes_status_last_used_idx").on(t.status, t.lastUsedAt),
      index("boxes_destroy_due_idx")
        .on(t.destroyRequestedAt)
        .where(sql`${t.destroyRequestedAt} is not null and ${t.status} <> 'destroyed'`),
      check("boxes_size_class", sql`${t.sizeClass} in ('small', 'standard', 'large')`),
      check("boxes_usage_class", sql`${t.usageClass} in ('small', 'standard', 'large')`),
    ],
  )
  .enableRLS();

/**
 * Every box start with the size class chosen and why (dynamic sizing), for cost reporting:
 * driver, class, a reason code and whether it was a resize. No PII, no content. System-only like
 * `boxes`: RLS forced, no policies, no grants; written only by `box_record_start`.
 */
export const boxStarts = app
  .table(
    "box_starts",
    {
      id: id(),
      boxId: uuid("box_id")
        .notNull()
        .references(() => boxes.id, { onDelete: "cascade" }),
      driver: text("driver").notNull(),
      sizeClass: text("size_class").notNull(),
      reason: text("reason").notNull(),
      resize: boolean("resize").notNull().default(false),
      startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
      /**
       * When the manager stopped this run (adaptive warm window, 2026-10-18): awake hours for the
       * fleet's cost cap. Null while running, or when a crash or the substrate's own stop ended it.
       */
      stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    },
    (t) => [
      index("box_starts_box_time_idx").on(t.boxId, t.startedAt),
      index("box_starts_time_idx").on(t.startedAt),
      check("box_starts_size_class", sql`${t.sizeClass} in ('small', 'standard', 'large')`),
    ],
  )
  .enableRLS();

/**
 * Sign-ins to remove from a household box (ADR-0021 as built, leaving a family): the member's
 * `accounts/<user id>` and `members/<user id>` folders. Queued in the same transaction that ends
 * the membership; the box manager calls the box agent's `POST /accounts/remove` when the box is
 * running (at once from the portal, else on the next start or sweep) and marks it done. No FK on
 * `user_id`: a deleted account's folders still have to go. System-only like `boxes`.
 */
export const boxAccountRemovals = app
  .table(
    "box_account_removals",
    {
      id: id(),
      boxId: uuid("box_id")
        .notNull()
        .references(() => boxes.id, { onDelete: "cascade" }),
      userId: uuid("user_id").notNull(),
      requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
      /** Removed from the box, or no longer needed because they came back to this family. */
      doneAt: timestamp("done_at", { withTimezone: true }),
      outcome: text("outcome"),
      attempts: integer("attempts").notNull().default(0),
      lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("box_account_removals_open_uq")
        .on(t.boxId, t.userId)
        .where(sql`${t.doneAt} is null`),
      check("box_account_removals_outcome", sql`${t.outcome} in ('removed', 'rejoined')`),
    ],
  )
  .enableRLS();
