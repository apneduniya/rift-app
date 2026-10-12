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

/** Google sign-in subject → user id, or null. Safe to call before any session exists. */
export async function resolveAuthIdentity(
  tx: Tx,
  provider: "google",
  subject: string,
): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.resolve_auth_identity(${provider}::app.auth_provider, ${subject}) as user_id`,
  );
  return firstValue<string>(r.rows, "user_id");
}

/** Portal session token hash → user id, or null if unknown, revoked or expired. */
export async function resolveWebSession(tx: Tx, tokenHash: string): Promise<string | null> {
  const r = await tx.execute(sql`select app_private.resolve_web_session(${tokenHash}) as user_id`);
  return firstValue<string>(r.rows, "user_id");
}

/** "Save my place" (S1b): holds a valid invite for 14 days, with an optional reminder email. */
export async function holdInvite(tx: Tx, codeHash: string, email: string | null): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.hold_invite(${codeHash}, ${email ?? ""}) as ok`,
  );
  return firstValue<boolean>(r.rows, "ok") === true;
}

/** The current user's household, created if they have none (call inside `withUser`). */
export async function ensureMyHousehold(tx: Tx): Promise<string> {
  const r = await tx.execute(sql`select app_private.ensure_my_household() as household_id`);
  const id = firstValue<string>(r.rows, "household_id");
  if (!id) throw new Error("ensure_my_household returned no household");
  return id;
}
