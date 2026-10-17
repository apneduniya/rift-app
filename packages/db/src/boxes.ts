import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * Agent boxes, one per household (ADR-0016 §1a). The table is system-only; these wrap its
 * functions. `ensureMyBox` and `boxForTurn` act for the current user, so run them inside
 * `withUser`; the rest are system paths for the box manager (`withSystem`).
 */
export type BoxStatus = "new" | "running" | "stopped" | "error" | "destroyed";

export interface BoxRow {
  id: string;
  householdId: string;
  driver: string;
  externalId: string | null;
  status: BoxStatus;
  endpoint: string | null;
  workspaceRoot: string | null;
  secretEnvelope: string;
  lastUsedAt: Date;
}

const toRow = (r: Record<string, unknown>): BoxRow => ({
  id: r["id"] as string,
  householdId: r["household_id"] as string,
  driver: r["driver"] as string,
  externalId: (r["external_id"] as string | null) ?? null,
  status: r["status"] as BoxStatus,
  endpoint: (r["endpoint"] as string | null) ?? null,
  workspaceRoot: (r["workspace_root"] as string | null) ?? null,
  secretEnvelope: r["secret_envelope"] as string,
  lastUsedAt: new Date(r["last_used_at"] as string | Date),
});

/** The current user's household box; created with `id`/`secretEnvelope` if there is none. */
export async function ensureMyBox(
  tx: Tx,
  input: { id: string; driver: string; secretEnvelope: string },
): Promise<BoxRow> {
  const r = await tx.execute(
    sql`select * from app_private.box_ensure_mine(${input.id}, ${input.driver}, ${input.secretEnvelope})`,
  );
  const row = r.rows[0];
  if (!row) throw new Error("box_ensure_mine returned no row");
  return toRow(row);
}

/**
 * The sign-in (plan owner) a turn of the current user runs on, and its household's box id (null if
 * that household has no box yet). Null when the user has no usable connected plan of `provider`.
 */
export async function boxForTurn(
  tx: Tx,
  provider: "claude" | "codex",
): Promise<{ accountUserId: string; boxId: string | null } | null> {
  const r = await tx.execute(
    sql`select * from app_private.box_for_turn(${provider}::app.ai_provider)`,
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    accountUserId: row["account_user_id"] as string,
    boxId: (row["box_id"] as string | null) ?? null,
  };
}

export async function getBox(tx: Tx, id: string): Promise<BoxRow | null> {
  const r = await tx.execute(sql`select * from app_private.box_get(${id})`);
  const row = r.rows[0];
  return row ? toRow(row) : null;
}

export interface BoxPatch {
  status?: BoxStatus;
  externalId?: string;
  endpoint?: string;
  workspaceRoot?: string;
  secretEnvelope?: string;
}

export async function saveBox(tx: Tx, id: string, patch: BoxPatch): Promise<void> {
  await tx.execute(
    sql`select app_private.box_save(${id}, ${patch.status ?? null}::app.box_status, ${patch.externalId ?? null}, ${patch.endpoint ?? null}, ${patch.workspaceRoot ?? null}, ${patch.secretEnvelope ?? null})`,
  );
}

export async function touchBox(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select app_private.box_touch(${id})`);
}

/** Running boxes not used since `before`. */
export async function idleBoxes(tx: Tx, before: Date): Promise<BoxRow[]> {
  const r = await tx.execute(sql`select * from app_private.boxes_idle(${before.toISOString()})`);
  return r.rows.map(toRow);
}

/** Stopped boxes holding a plan sign-in, not used since `before`. */
export async function staleBoxes(tx: Tx, before: Date): Promise<BoxRow[]> {
  const r = await tx.execute(sql`select * from app_private.boxes_stale(${before.toISOString()})`);
  return r.rows.map(toRow);
}

/** True if a member of the box's household has a plan sign-in (never destroy it automatically). */
export async function boxSignedIn(tx: Tx, id: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.box_signed_in(${id}) as signed_in`);
  return r.rows[0]?.["signed_in"] === true;
}
