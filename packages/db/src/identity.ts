import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { channelIdentities } from "./schema/identity.js";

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

export type LinkOutcome = "linked" | "unknown" | "expired" | "taken";

/**
 * A link code from an inbound message (`app_private.link_whatsapp`): binds the sender to the
 * code's user (`linked`), or says why not — `unknown` (no live code), `expired`, or `taken` (the
 * number belongs to someone else). The last two are recorded for the portal to show.
 */
export async function linkWhatsApp(
  tx: Tx,
  input: { codeHash: string; channel: Channel; externalId: string; identityId: string },
): Promise<{ userId: string | null; outcome: LinkOutcome }> {
  const r = await tx.execute(
    sql`select * from app_private.link_whatsapp(${input.codeHash}, ${input.channel}::app.channel, ${input.externalId}, ${input.identityId}::uuid)`,
  );
  const row = r.rows[0];
  return {
    userId: (row?.["user_id"] as string | null | undefined) ?? null,
    outcome: (row?.["outcome"] as LinkOutcome | undefined) ?? "unknown",
  };
}

/** Like `linkWhatsApp`, but only the user id when the number was linked (null otherwise). */
export async function redeemLinkCode(
  tx: Tx,
  input: { codeHash: string; channel: Channel; externalId: string; identityId: string },
): Promise<string | null> {
  const r = await linkWhatsApp(tx, input);
  return r.outcome === "linked" ? r.userId : null;
}

/** Why the current user's latest WhatsApp code failed, if it did (call inside `withUser`). */
export async function myLinkFailure(tx: Tx): Promise<"expired" | "taken" | null> {
  const r = await tx.execute(sql`select app_private.my_link_failure() as failure`);
  return firstValue<"expired" | "taken">(r.rows, "failure");
}

/** Sign-in identity (Google subject or lower-case email) → user id, or null. Safe to call before any session exists. */
export async function resolveAuthIdentity(
  tx: Tx,
  provider: "google" | "email" | "microsoft",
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
    provider: "google" | "email" | "microsoft";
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

/** The person's own WhatsApp link, for Connections: only the last 4 digits and since when. */
export interface WhatsAppLink {
  last4: string;
  since: Date;
}

/**
 * The signed-in person's verified WhatsApp number (call inside `withUser`; RLS shows only their
 * own). The full number never leaves this function: Connections shows "ending 4567".
 */
export async function myWhatsAppLink(tx: Tx, userId: string): Promise<WhatsAppLink | null> {
  const [row] = await tx
    .select({ number: channelIdentities.externalId, verifiedAt: channelIdentities.verifiedAt })
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.userId, userId),
        eq(channelIdentities.channel, "whatsapp"),
        isNotNull(channelIdentities.verifiedAt),
      ),
    )
    .orderBy(asc(channelIdentities.verifiedAt))
    .limit(1);
  if (!row?.verifiedAt) return null;
  const digits = row.number.replace(/\D/g, "");
  return { last4: digits.slice(-4), since: row.verifiedAt };
}
