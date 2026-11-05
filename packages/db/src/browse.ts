import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * Browsing sessions for bookings (ADR-0033), for the toolhost (system). Each call is an
 * `app_private` function: the table is system-only.
 */
const rows = (r: { rows: Record<string, unknown>[] }) => r.rows;

export type BrowseStart = "ok" | "not_allowed" | "closed" | "limit";

/** Records a new session and its VM start, if this person may start one now. */
export async function browseSessionStart(
  tx: Tx,
  id: string,
  userId: string,
  dailyLimit: number,
): Promise<BrowseStart> {
  const r = await tx.execute(
    sql`select app_private.browse_session_start(${id}, ${userId}, ${dailyLimit}) as outcome`,
  );
  return rows(r)[0]?.["outcome"] as BrowseStart;
}

/** Before each step: this person may still browse (a parent of an open family, ADR-0035). */
export async function browseSessionAllowed(tx: Tx, userId: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.browse_session_allowed(${userId}) as ok`);
  return rows(r)[0]?.["ok"] === true;
}

/** The session's VM exists: `driver:externalId`. */
export async function browseSessionVm(tx: Tx, id: string, boxRef: string): Promise<void> {
  await tx.execute(sql`select app_private.browse_session_vm(${id}, ${boxRef})`);
}

/** These sessions are still held by this toolhost. */
export async function browseSessionsSeen(tx: Tx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.execute(sql`select app_private.browse_sessions_seen(${`{${ids.join(",")}}`}::uuid[])`);
}

/** The session ended; its VM is destroyed or never existed. */
export async function browseSessionEnd(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select app_private.browse_session_end(${id})`);
}

/** Sessions nobody has seen for `afterSeconds`: their VMs are to be destroyed. */
export async function browseSessionsLost(
  tx: Tx,
  afterSeconds: number,
): Promise<{ id: string; boxRef: string | null }[]> {
  const r = await tx.execute(
    sql`select * from app_private.browse_sessions_lost(make_interval(secs => ${afterSeconds}))`,
  );
  return rows(r).map((x) => ({ id: x["id"] as string, boxRef: (x["box_ref"] as string) ?? null }));
}
