import { sql } from "drizzle-orm";
import { pgSchema, timestamp, uuid } from "drizzle-orm/pg-core";

/** All application tables live in `app`; DBOS uses its own schema (ADR-0007). */
export const app = pgSchema("app");

/** The user id the DAL set for this transaction; NULL when unset, so policies match nothing. */
export const currentUserId = sql`app_private.current_user_id()`;

export const id = () => uuid("id").primaryKey();

export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};
