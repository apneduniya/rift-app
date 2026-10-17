import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * What Otie stored from one of the current user's accounts (flow E7): today, the Family Week
 * items read from its calendar (ADR-0022). Mail and calendars are otherwise read live. Both go
 * through `app_private` functions: the week tables are system-only. Call inside `withUser`.
 */
export async function accountItemCount(tx: Tx, account: string): Promise<number> {
  const r = await tx.execute(sql`select app_private.week_account_item_count(${account}) as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** Deletes it (after the account is removed); returns how many Family Week items went. */
export async function forgetAccountData(tx: Tx, account: string): Promise<number> {
  const r = await tx.execute(sql`select app_private.week_forget_account(${account}) as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}
