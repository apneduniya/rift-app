import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * "Forget that": hides the fact everywhere and clears its embedding and evidence (ADR-0008).
 * Call inside `withUser` in a private scope. False if the user may not forget it.
 */
export async function forgetFact(tx: Tx, factId: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.forget_fact(${factId}::uuid) as ok`);
  return r.rows[0]?.["ok"] === true;
}
