export {
  claimRolledBack,
  HOLD_QUEUE_TIMEOUT_MS,
  holdTestQueue,
  seed,
  seedUser,
} from "../testing.js";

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
