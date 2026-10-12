import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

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
): Promise<{ doc: unknown; title: string; createdAt: Date; expiresAt: Date } | null> {
  const r = await tx.execute(sql`select * from app_private.view_page(${tokenHash})`);
  const row = r.rows[0];
  return row
    ? {
        doc: row["doc"],
        title: row["title"] as string,
        createdAt: new Date(row["created_at"] as string),
        expiresAt: new Date(row["expires_at"] as string),
      }
    : null;
}
