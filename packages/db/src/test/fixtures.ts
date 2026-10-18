import { sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { type Tx, withSystem } from "../dal.js";

export { seed, seedUser } from "../testing.js";

export const HASH_KEY = "test-only-hash-key-0123456789abcdef";

/** Drizzle wraps driver errors ("Failed query: …"); return the Postgres message underneath. */
export async function pgErrorOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return cause instanceof Error ? cause.message : String(cause);
  }
  throw new Error("expected the query to fail");
}

class RolledBack extends Error {
  constructor(readonly value: unknown) {
    super("rolled back");
  }
}

/**
 * Runs a sweep claim (`dueWeekRefreshes`, `dueSchoolRefreshes`, `dueHandoverSyncs`) in a test.
 * The test files run in parallel against one database, and a claim takes every family that is
 * due, not just the test's own, so:
 * - it always rolls back: a claim never commits, so it can't take another file's family away
 *   (`refresh_claimed_at` / `sync_claimed_at` set) before that file looks;
 * - it holds one advisory lock for the transaction: no claim runs while another file's claim holds
 *   rows `FOR UPDATE`, which `SKIP LOCKED` would otherwise leave out.
 * Several claims in `fn` share the transaction, so "claimed once, then not due" still shows.
 * Use a limit well above the number of families the suite creates: nothing is ever claimed for
 * real, so the families of every test stay due.
 */
export async function claimRolledBack<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    await withSystem(db, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('rift-test:sweep-claims'))`);
      throw new RolledBack(await fn(tx));
    });
  } catch (e) {
    if (e instanceof RolledBack) return e.value as T;
    throw e;
  }
  throw new Error("claimRolledBack: no result");
}
