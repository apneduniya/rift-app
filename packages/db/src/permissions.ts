import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

function ok(rows: readonly Record<string, unknown>[]): boolean {
  return rows[0]?.["ok"] === true;
}

/** Settles one pending card if the hash still matches and it hasn't expired (ADR-0010 §4). */
export async function settleApproval(
  tx: Tx,
  input: {
    approvalId: string;
    actionHash: string;
    approve: boolean;
    via: "card" | "chat" | "portal";
  },
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.settle_approval(${input.approvalId}::uuid, ${input.actionHash}, ${input.approve}, ${input.via}::app.grant_via) as ok`,
  );
  return ok(r.rows);
}

export async function finishApproval(
  tx: Tx,
  approvalId: string,
  succeeded: boolean,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.finish_approval(${approvalId}::uuid, ${succeeded}) as ok`,
  );
  return ok(r.rows);
}

/** Uses a standing grant once; false if revoked, expired or out of uses. */
export async function useGrant(tx: Tx, grantId: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.use_grant(${grantId}::uuid) as ok`);
  return ok(r.rows);
}
