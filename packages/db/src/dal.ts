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
 * A pooled connection found dead (the pooler closed it, or a frozen serverless function woke to a
 * dead socket): node-postgres says "Connection terminated" or the socket's ECONNRESET/EPIPE.
 */
export function connectionLost(error: unknown): boolean {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    const code = (e as { code?: unknown }).code;
    if (code === "ECONNRESET" || code === "EPIPE") return true;
    if (/Connection terminated|Client has encountered a connection error/.test(e.message))
      return true;
  }
  return false;
}

/**
 * Runs a transaction, once more on a fresh connection if the first one was found dead before any
 * of the caller's work ran (`started` not yet called). Nothing was sent then, so the retry can't
 * repeat a write. Once the work has begun, a lost connection is the caller's error as before.
 */
async function transaction<T>(
  db: Database,
  fn: (tx: Tx, started: () => void) => Promise<T>,
): Promise<T> {
  let begun = false;
  const run = () => db.transaction((tx) => fn(tx, () => void (begun = true)));
  try {
    return await run();
  } catch (error) {
    if (begun || !connectionLost(error)) throw error;
    begun = false;
    return run();
  }
}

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
  return transaction(db, async (tx, started) => {
    await tx.execute(
      sql`select set_config('app.user_id', ${userId}, true), set_config('app.scope', ${scope.kind}, true), set_config('app.group_id', ${groupId}, true)`,
    );
    started();
    return fn(tx);
  });
}

/** Runs `fn` in a transaction with no user; RLS-protected tables return nothing. */
export async function withSystem<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(db, async (tx, started) => {
    // BEGIN has gone through by now: a dead connection would have failed it.
    started();
    return fn(tx);
  });
}
