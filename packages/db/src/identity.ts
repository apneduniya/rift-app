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

/** Sign-in identity (Google subject or lower-case email) → user id, or null. Safe to call before any session exists. */
export async function resolveAuthIdentity(
  tx: Tx,
  provider: "google" | "email",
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

/** Email sign-in: issue a code (hashes only). False when the address asked too often. */
export async function issueEmailCode(
  tx: Tx,
  input: { id: string; emailHash: string; codeHash: string; ttlSeconds: number },
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.issue_email_code(${input.id}::uuid, ${input.emailHash}, ${input.codeHash}, make_interval(secs => ${input.ttlSeconds})) as ok`,
  );
  return firstValue<boolean>(r.rows, "ok") === true;
}

/** Email sign-in: true once for the right code; wrong tries count towards a limit of 5. */
export async function redeemEmailCode(
  tx: Tx,
  emailHash: string,
  codeHash: string,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.redeem_email_code(${emailHash}, ${codeHash}) as ok`,
  );
  return firstValue<boolean>(r.rows, "ok") === true;
}

export type SignInOutcome = "existing" | "linked" | "created";

/**
 * Sign-in with account linking (`app_private.sign_in_identity`): a known identity signs in; a
 * new identity whose verified address a user already owns is attached to that user; otherwise a
 * new account is created. `emailVerified` must be true only for an address proven by an email
 * code or one Google is authoritative for. Null for a deleted account.
 */
export async function signInIdentity(
  tx: Tx,
  input: {
    provider: "google" | "email";
    subject: string;
    email: string;
    emailVerified: boolean;
    newUserId: string;
    identityId: string;
    displayName: string | null;
  },
): Promise<{ userId: string; outcome: SignInOutcome } | null> {
  const r = await tx.execute(
    sql`select * from app_private.sign_in_identity(${input.provider}::app.auth_provider, ${input.subject}, ${input.email}, ${input.emailVerified}, ${input.newUserId}::uuid, ${input.identityId}::uuid, ${input.displayName ?? ""})`,
  );
  const row = r.rows[0];
  if (!row) return null;
  return { userId: row["user_id"] as string, outcome: row["outcome"] as SignInOutcome };
}

/** Session token hash → user id, enforcing expiry, revocation and the idle timeout; records activity. */
export async function touchWebSession(
  tx: Tx,
  tokenHash: string,
  idleSeconds: number,
): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.touch_web_session(${tokenHash}, make_interval(secs => ${idleSeconds})) as user_id`,
  );
  return firstValue<string>(r.rows, "user_id");
}

/** Counts one hit against a rate-limit bucket (pass a keyed hash); false once over `max` in the window. */
export async function hitRateLimit(
  tx: Tx,
  bucket: string,
  windowSeconds: number,
  max: number,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.hit_rate_limit(${bucket}, make_interval(secs => ${windowSeconds}), ${max}) as ok`,
  );
  return firstValue<boolean>(r.rows, "ok") === true;
}

/** Marks the current user's account deleted and removes every way into it (call inside `withUser`). */
export async function deleteMyAccount(tx: Tx): Promise<void> {
  await tx.execute(sql`select app_private.delete_my_account()`);
}
