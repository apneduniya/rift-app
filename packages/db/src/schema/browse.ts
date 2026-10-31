import { index, timestamp, text, uuid } from "drizzle-orm/pg-core";
import { app } from "./common.js";

/**
 * A live browsing session for a booking (ADR-0033): one browser VM per person, driven by the
 * toolhost. The VM is the substrate's; the row is how a lost one is found and destroyed: the
 * toolhost that holds it updates `seen_at` while it lives, and any toolhost destroys a VM whose
 * row stopped being seen (a restart, a crash). No foreign keys, like `browser_vm_leftovers`: a
 * member or family deleted mid-session must not drop the only record of a running VM.
 * System-only: RLS forced, no policies, reached through `app_private.browse_*` functions.
 */
export const browseSessions = app
  .table(
    "browse_sessions",
    {
      id: uuid("id").primaryKey(),
      userId: uuid("user_id").notNull(),
      householdId: uuid("household_id").notNull(),
      /** The `browser_vm_starts` row this VM counts as (fleet starts and compute). */
      vmStartId: uuid("vm_start_id").notNull(),
      /** `driver:externalId` once the VM exists. */
      boxRef: text("box_ref"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("browse_sessions_seen_idx").on(t.seenAt)],
  )
  .enableRLS();
