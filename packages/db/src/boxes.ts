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
  /** Dynamic sizing (ADR-0016, 2026-10-18): the class of the last start. */
  sizeClass: BoxSizeClass | null;
  resizedAt: Date | null;
  /** The last run, from the box agent's metrics; null before the first reading. */
  usage: BoxUsageRow | null;
  /** Its family closed and it waits to be deleted through the provider (ADR-0021 as built). */
  destroyRequestedAt: Date | null;
}

/** Provider-neutral size classes (the vendor's machine types never reach the database). */
export type BoxSizeClass = "small" | "standard" | "large";

export interface BoxUsageRow {
  class: BoxSizeClass;
  peakBytes: number;
  oomKills: number;
  oomStreak: number;
  at: Date;
}

const date = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string | Date);

const toRow = (r: Record<string, unknown>): BoxRow => {
  const usageAt = date(r["usage_at"]);
  return {
    id: r["id"] as string,
    householdId: r["household_id"] as string,
    driver: r["driver"] as string,
    externalId: (r["external_id"] as string | null) ?? null,
    status: r["status"] as BoxStatus,
    endpoint: (r["endpoint"] as string | null) ?? null,
    workspaceRoot: (r["workspace_root"] as string | null) ?? null,
    secretEnvelope: r["secret_envelope"] as string,
    lastUsedAt: new Date(r["last_used_at"] as string | Date),
    sizeClass: (r["size_class"] as BoxSizeClass | null) ?? null,
    resizedAt: date(r["resized_at"]),
    destroyRequestedAt: date(r["destroy_requested_at"]),
    usage:
      r["usage_class"] && usageAt
        ? {
            class: r["usage_class"] as BoxSizeClass,
            peakBytes: Number(r["usage_peak_bytes"] ?? 0),
            oomKills: Number(r["usage_oom_kills"] ?? 0),
            oomStreak: Number(r["usage_oom_streak"] ?? 0),
            at: usageAt,
          }
        : null,
  };
};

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

/** Records a start's size class on the box and in the start log (cost reporting). System path. */
export async function recordBoxStart(
  tx: Tx,
  id: string,
  start: { driver: string; class: BoxSizeClass; reason: string; resize: boolean },
): Promise<void> {
  await tx.execute(
    sql`select app_private.box_record_start(${id}, ${start.driver}, ${start.class}, ${start.reason}, ${start.resize})`,
  );
}

/** Closes the box's open run in the start log (adaptive warm window). System path. */
export async function recordBoxStop(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select app_private.box_record_stop(${id})`);
}

export interface BoxActivityRow {
  timeZone: string;
  /** 24 counts, by local hour of day. */
  turnsByHour: number[];
  recentTurns: number;
}

/** The household's turns by local hour since `since`, and since `recentSince`. System path. */
export async function boxActivity(
  tx: Tx,
  id: string,
  since: Date,
  recentSince: Date,
): Promise<BoxActivityRow | null> {
  const r = await tx.execute(
    sql`select * from app_private.box_activity(${id}, ${since.toISOString()}, ${recentSince.toISOString()})`,
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    timeZone: row["time_zone"] as string,
    turnsByHour: ((row["turns_by_hour"] as unknown[] | null) ?? []).map(Number),
    recentTurns: Number(row["recent_turns"] ?? 0),
  };
}

export interface BoxFleetUsageRow {
  hoursByClass: Record<BoxSizeClass, number>;
  starts: number;
}

/**
 * Fleet-wide awake hours by class since `since` (open runs not still running count at most
 * `maxOpenMs`) and starts since `startsSince`. System path.
 */
export async function boxFleetUsage(
  tx: Tx,
  since: Date,
  startsSince: Date,
  maxOpenMs: number,
): Promise<BoxFleetUsageRow> {
  const r = await tx.execute(
    sql`select * from app_private.box_fleet_usage(${since.toISOString()}, ${startsSince.toISOString()}, make_interval(secs => ${maxOpenMs / 1000}))`,
  );
  const row = r.rows[0] ?? {};
  return {
    hoursByClass: {
      small: Number(row["small_hours"] ?? 0),
      standard: Number(row["standard_hours"] ?? 0),
      large: Number(row["large_hours"] ?? 0),
    },
    starts: Number(row["starts"] ?? 0),
  };
}

/** The last run's memory and OOM kills (from the box agent). System path. */
export async function saveBoxUsage(tx: Tx, id: string, usage: BoxUsageRow): Promise<void> {
  await tx.execute(
    sql`select app_private.box_save_usage(${id}, ${usage.class}, ${Math.round(usage.peakBytes)}, ${usage.oomKills}, ${usage.oomStreak}, ${usage.at.toISOString()})`,
  );
}

/** Claims the box's one resize per window across processes; true if this caller got it. */
export async function claimBoxResize(tx: Tx, id: string, before: Date): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.box_claim_resize(${id}, ${before.toISOString()}) as claimed`,
  );
  return r.rows[0]?.["claimed"] === true;
}

export interface BoxSizingSignals {
  signedInMembers: number;
  activeTurns: number;
  routinesDue: number;
  pendingTranscriptions: number;
}

/** Counts of what the box's household has going on (sizing policy). System path. */
export async function boxSizingSignals(
  tx: Tx,
  id: string,
  horizon: Date,
): Promise<BoxSizingSignals> {
  const r = await tx.execute(
    sql`select * from app_private.box_sizing_signals(${id}, ${horizon.toISOString()})`,
  );
  const row = r.rows[0] ?? {};
  return {
    signedInMembers: Number(row["signed_in_members"] ?? 0),
    activeTurns: Number(row["active_turns"] ?? 0),
    routinesDue: Number(row["routines_due"] ?? 0),
    pendingTranscriptions: Number(row["pending_transcriptions"] ?? 0),
  };
}

/**
 * Sign-ins waiting to be removed from this box (people who left its family, ADR-0021 as built).
 * Anyone back in the family since is dropped from the queue. System path.
 */
export async function boxAccountRemovalsDue(tx: Tx, id: string): Promise<string[]> {
  const r = await tx.execute(sql`select * from app_private.box_account_removals_due(${id}) as u`);
  return r.rows.map((row) => row["u"] as string);
}

/** The box agent removed (`ok`) or failed to remove a sign-in. System path. */
export async function boxAccountRemoved(
  tx: Tx,
  id: string,
  userId: string,
  ok: boolean,
): Promise<void> {
  await tx.execute(sql`select app_private.box_account_removed(${id}, ${userId}, ${ok})`);
}

/** Running boxes with sign-ins waiting to be removed (the sweep). System path. */
export async function boxesWithRemovals(tx: Tx): Promise<BoxRow[]> {
  const r = await tx.execute(sql`select * from app_private.boxes_with_removals()`);
  return r.rows.map(toRow);
}

/** Boxes of closed families waiting to be deleted, past their retry backoff (the sweep). System. */
export async function boxesToDestroy(tx: Tx, limit: number): Promise<BoxRow[]> {
  const r = await tx.execute(sql`select * from app_private.boxes_to_destroy(${limit})`);
  return r.rows.map(toRow);
}

/** The provider deleted the box: mark it destroyed, clear its endpoint, audit. System path. */
export async function boxDestroyed(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select app_private.box_destroyed(${id})`);
}

/** The provider's delete failed (`error`: a short code, never a URL). Returns attempts so far. */
export async function boxDestroyFailed(tx: Tx, id: string, error: string): Promise<number> {
  const r = await tx.execute(sql`select app_private.box_destroy_failed(${id}, ${error}) as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}
