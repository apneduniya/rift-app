import { uuidv7 } from "@rift/core";
import pg from "pg";

/** Seeds rows as the superuser (bypassing RLS), the way an admin script or migration would. */
export async function seed(
  adminUrl: string,
  statements: Array<[string, unknown[]]>,
): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    for (const [text, values] of statements) await client.query(text, values);
  } finally {
    await client.end();
  }
}

export async function seedUser(adminUrl: string, displayName: string): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    ["insert into app.users (id, display_name) values ($1, $2)", [id, displayName]],
  ]);
  return id;
}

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
