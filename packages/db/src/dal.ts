import { isUuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import type { Database } from "./client.js";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Runs `fn` in a transaction scoped to one user: row-level security sees `app.user_id` for
 * this transaction only (`set_config(..., true)`), so it never leaks to the next use of the
 * pooled connection.
 */
export async function withUser<T>(
  db: Database,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!isUuidv7(userId)) throw new TypeError("withUser: userId must be a UUIDv7");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return fn(tx);
  });
}

/** Runs `fn` in a transaction with no user; RLS-protected tables return nothing. */
export async function withSystem<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx));
}
