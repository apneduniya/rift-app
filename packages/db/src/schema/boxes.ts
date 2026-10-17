import { sql } from "drizzle-orm";
import { index, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
      ...timestamps,
    },
    (t) => [
      uniqueIndex("boxes_one_live_per_household_uq")
        .on(t.householdId)
        .where(sql`${t.status} <> 'destroyed'`),
      index("boxes_status_last_used_idx").on(t.status, t.lastUsedAt),
    ],
  )
  .enableRLS();
