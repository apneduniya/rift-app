import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { pages } from "./schema/index.js";

/** People whose daily summary routine doesn't match their settings (ids only, system role). */
export async function dailySummariesToSync(tx: Tx, limit: number): Promise<string[]> {
  const r = await tx.execute(sql`select * from app_private.daily_summaries_to_sync(${limit})`);
  return r.rows.map((row) => row["user_id"] as string);
}

/** Active routines due by `until`, across users (ids only); each run happens in its user's RLS. */
export async function dueRoutines(
  tx: Tx,
  until: Date,
  limit: number,
): Promise<Array<{ id: string; userId: string; nextRunAt: Date }>> {
  const r = await tx.execute(
    sql`select * from app_private.due_routines(${until.toISOString()}::timestamptz, ${limit})`,
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    userId: row["user_id"] as string,
    nextRunAt: new Date(row["next_run_at"] as string),
  }));
}

/** A live page by token hash (counts the view), or null for missing, expired or revoked. */
export async function viewPage(
  tx: Tx,
  tokenHash: string,
): Promise<{
  doc: unknown;
  title: string;
  createdAt: Date;
  expiresAt: Date;
  /** The owner's time zone, for the dates on the page. */
  timeZone: string;
} | null> {
  const r = await tx.execute(sql`select * from app_private.view_page(${tokenHash})`);
  const row = r.rows[0];
  return row
    ? {
        doc: row["doc"],
        title: row["title"] as string,
        createdAt: new Date(row["created_at"] as string),
        expiresAt: new Date(row["expires_at"] as string),
        timeZone: row["time_zone"] as string,
      }
    : null;
}

/**
 * Creates a page for the current user (call inside `withUser`). Returns the link token; only its
 * SHA-256 is stored, so the link can't be recovered from the database.
 */
export async function createPage(
  tx: Tx,
  input: {
    id: string;
    userId: string;
    doc: unknown;
    title: string;
    runId: string | null;
    expiresAt: Date;
  },
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await tx.insert(pages).values({
    id: input.id,
    userId: input.userId,
    tokenHash,
    runId: input.runId,
    doc: input.doc,
    title: input.title,
    expiresAt: input.expiresAt,
  });
  return token;
}
