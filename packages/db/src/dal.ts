import { isUuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import type { Database } from "./client.js";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Memory scope of a turn (ADR-0008): `private` for 1:1 turns, `group` for a group turn. Comes
 * from the turn token set by the worker, never from model output.
 */
export type Scope = { kind: "private" } | { kind: "group"; groupId: string };

const PRIVATE: Scope = { kind: "private" };

/**
 * Runs `fn` in a transaction scoped to one user and one memory scope. Row-level security sees
 * `app.user_id`, `app.scope` and `app.group_id` for this transaction only (`set_config(..., true)`),
 * so nothing leaks to the next use of a pooled connection.
 */
export async function withUser<T>(
  db: Database,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
  scope: Scope = PRIVATE,
): Promise<T> {
  if (!isUuidv7(userId)) throw new TypeError("withUser: userId must be a UUIDv7");
  if (scope.kind === "group" && !isUuidv7(scope.groupId)) {
    throw new TypeError("withUser: groupId must be a UUIDv7");
  }
  const groupId = scope.kind === "group" ? scope.groupId : "";
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.user_id', ${userId}, true), set_config('app.scope', ${scope.kind}, true), set_config('app.group_id', ${groupId}, true)`,
    );
    return fn(tx);
  });
}

/** Runs `fn` in a transaction with no user; RLS-protected tables return nothing. */
export async function withSystem<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx));
}
