import { sql } from "drizzle-orm";
import { index, jsonb, pgPolicy, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { app, currentUserId, id } from "./common.js";
import { users } from "./identity.js";

/**
 * Append-only record of consent, connections, approvals, outward actions and deletions
 * (ADR-0007, ADR-0010 §4). The app role may insert and read its own rows; never update or
 * delete (enforced by grants in the security migration). Never holds message content.
 */
export const auditEvents = app
  .table(
    "audit_events",
    {
      id: id(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
      actor: text("actor").notNull(),
      type: text("type").notNull(),
      data: jsonb("data").notNull().default({}),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("audit_events_user_created_idx").on(t.userId, t.createdAt),
      pgPolicy("audit_events_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("audit_events_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();
