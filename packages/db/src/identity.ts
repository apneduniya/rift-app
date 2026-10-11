import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

type Channel = "whatsapp" | "web" | "telegram";

function firstValue<T>(rows: readonly Record<string, unknown>[], key: string): T | null {
  const row = rows[0];
  return row ? ((row[key] ?? null) as T | null) : null;
}

/** Verified sender → user id, or null. Safe to call before any user context exists. */
export async function resolveIdentity(
  tx: Tx,
  channel: Channel,
  externalId: string,
): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.resolve_identity(${channel}::app.channel, ${externalId}) as user_id`,
  );
  return firstValue<string>(r.rows, "user_id");
}

export async function checkInvite(tx: Tx, codeHash: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.check_invite(${codeHash}) as ok`);
  return firstValue<boolean>(r.rows, "ok") === true;
}

/** Consumes the invite for the current user (call inside `withUser`). */
export async function claimInvite(tx: Tx, codeHash: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.claim_invite(${codeHash}) as ok`);
  return firstValue<boolean>(r.rows, "ok") === true;
}

/** Issues a WhatsApp link code for the current user (call inside `withUser`). */
export async function issueLinkCode(
  tx: Tx,
  input: { id: string; codeHash: string; ttlSeconds: number },
): Promise<void> {
  await tx.execute(
    sql`select app_private.issue_link_code(${input.id}::uuid, ${input.codeHash}, 'whatsapp_link'::app.link_code_purpose, make_interval(secs => ${input.ttlSeconds}))`,
  );
}

/** Consumes a link code from an inbound message and binds the sender. Null if not accepted. */
export async function redeemLinkCode(
  tx: Tx,
  input: { codeHash: string; channel: Channel; externalId: string; identityId: string },
): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.redeem_link_code(${input.codeHash}, ${input.channel}::app.channel, ${input.externalId}, ${input.identityId}::uuid) as user_id`,
  );
  return firstValue<string>(r.rows, "user_id");
}
