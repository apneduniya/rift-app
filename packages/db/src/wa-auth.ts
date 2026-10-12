import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/** `text[]` parameter; drizzle would otherwise expand a JS array into a row. */
const textArray = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;

/**
 * WhatsApp auth state rows for one Rift number (ADR-0002 §2). Values are ciphertext envelopes made
 * by the gateway; this layer never sees plaintext. Run inside `withSystem`.
 */
export async function waAuthGet(
  tx: Tx,
  shard: number,
  keys: readonly string[],
): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const r = await tx.execute(
    sql`select * from app_private.gw_wa_auth_get(${shard}, ${textArray(keys)})`,
  );
  return new Map(r.rows.map((row) => [row["key"] as string, row["value_ct"] as string]));
}

export async function waAuthSet(
  tx: Tx,
  shard: number,
  entries: ReadonlyMap<string, string>,
): Promise<void> {
  if (entries.size === 0) return;
  await tx.execute(
    sql`select app_private.gw_wa_auth_set(${shard}, ${textArray([...entries.keys()])}, ${textArray([...entries.values()])})`,
  );
}

export async function waAuthDelete(tx: Tx, shard: number, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  await tx.execute(sql`select app_private.gw_wa_auth_delete(${shard}, ${textArray(keys)})`);
}

/** Forgets every key of one number (unpairing). Returns how many rows were removed. */
export async function waAuthClear(tx: Tx, shard: number): Promise<number> {
  const r = await tx.execute(sql`select app_private.gw_wa_auth_clear(${shard}) as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}
