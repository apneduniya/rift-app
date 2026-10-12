import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

export interface GroupSync {
  externalId: string;
  name: string | null;
  /** E.164 of the person who made the change (who added Rift, for a new group). */
  actor: string;
  /** Members after the change, without Rift. */
  members: string[];
  at: Date;
}

/** Records a group Rift is in and syncs its members (ADR-0002 §7). */
export async function syncGroup(
  tx: Tx,
  g: GroupSync,
): Promise<{ groupId: string; addedByUser: string | null; confirmed: boolean }> {
  const members = sql`array[${sql.join(
    g.members.map((m) => sql`${m}`),
    sql`, `,
  )}]::text[]`;
  const r =
    await tx.execute(sql`select * from app_private.gw_group_sync(${g.externalId}, ${g.name}, ${g.actor},
    ${g.members.length > 0 ? members : sql`'{}'::text[]`}, ${g.at.toISOString()}::timestamptz, ${uuidv7()}::uuid)`);
  const row = r.rows[0] ?? {};
  return {
    groupId: row["group_id"] as string,
    addedByUser: (row["added_by_user"] as string | null) ?? null,
    confirmed: row["confirmed"] === true,
  };
}

export async function pendingGroup(
  tx: Tx,
  userId: string,
): Promise<{ groupId: string; externalId: string; name: string | null } | null> {
  const r = await tx.execute(sql`select * from app_private.gw_pending_group(${userId}::uuid)`);
  const row = r.rows[0];
  return row
    ? {
        groupId: row["group_id"] as string,
        externalId: row["external_id"] as string,
        name: (row["name"] as string | null) ?? null,
      }
    : null;
}

export async function confirmGroup(tx: Tx, groupId: string, userId: string): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_group_confirm(${groupId}::uuid, ${userId}::uuid) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export async function groupLeft(tx: Tx, externalId: string): Promise<void> {
  await tx.execute(sql`select app_private.gw_group_left(${externalId})`);
}
