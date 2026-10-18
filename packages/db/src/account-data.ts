import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/** A uuid[] parameter (an empty array included). */
const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * What Otie stored from one of the current user's accounts (flow E7): today, the Family Week
 * items read from its calendar (ADR-0022). Mail and calendars are otherwise read live. Both go
 * through `app_private` functions: the week tables are system-only. Call inside `withUser`.
 */
export async function accountItemCount(
  tx: Tx,
  account: string,
  /** The account's connections (`connected_accounts.id`): what items read from them are keyed on. */
  connectionIds: readonly string[] = [],
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.week_account_item_count(${account}, ${uuids(connectionIds)}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * Deletes it: the items read from these connections (by id, so a stand-in label filled in later
 * still matches), and rows without one by address. Call before deleting the connection rows.
 * Returns how many Family Week items went.
 */
export async function forgetAccountData(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.week_forget_account(${account}, ${uuids(connectionIds)}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * A reconnect retires older connections for the same address and app: their Family Week rows
 * move to the new one. Call before deleting the old rows. Returns how many items moved.
 */
export async function repointWeekConnection(
  tx: Tx,
  fromIds: readonly string[],
  toId: string,
): Promise<number> {
  if (fromIds.length === 0) return 0;
  const r = await tx.execute(
    sql`select app_private.week_repoint_connection(${uuids(fromIds)}, ${toId}::uuid) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * School items filed from mail read from one of the current user's mailboxes (ADR-0024): read
 * from these connections, or, without one, from that address. The confirm screen counts them.
 */
export async function schoolMailItemCount(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.school_account_item_count(${account}, ${uuids(connectionIds)}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * Deletes them, and the mail rows they came from. Call before deleting the connection rows.
 * Returns how many School items went.
 */
export async function forgetSchoolMail(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.school_forget_account(${account}, ${uuids(connectionIds)}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** A reconnect: the school mail read from the retired connections moves to the new one. */
export async function repointSchoolMail(
  tx: Tx,
  fromIds: readonly string[],
  toId: string,
): Promise<number> {
  if (fromIds.length === 0) return 0;
  const r = await tx.execute(
    sql`select app_private.school_repoint_connection(${uuids(fromIds)}, ${toId}::uuid) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}
