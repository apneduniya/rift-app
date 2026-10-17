import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgPolicy,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id } from "./common.js";
import { users } from "./identity.js";

export const authProvider = app.enum("auth_provider", ["google", "email", "microsoft"]);

/**
 * How a person signs in to the portal (ADR-0011, ADR-0015 §6): their Google account's stable
 * subject id, or their email address (lower case) for email sign-in. Sign-in only — data access
 * lives in `connected_accounts`. Created and looked up only through
 * `app_private.sign_in_identity`, never read across users. `(provider, subject)` is unique, so
 * one identity can never belong to two users. `email_verified`: the address was proven (email
 * code) or Google is authoritative for it (verified Gmail or Workspace address).
 */
export const authIdentities = app
  .table(
    "auth_identities",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      provider: authProvider("provider").notNull(),
      subject: text("subject").notNull(),
      email: text("email").notNull(),
      emailVerified: boolean("email_verified").notNull().default(false),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("auth_identities_subject_uq").on(t.provider, t.subject),
      index("auth_identities_user_idx").on(t.userId),
      pgPolicy("auth_identities_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("auth_identities_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/**
 * Portal sessions (ADR-0011): the cookie holds a random token; only its SHA-256 is stored.
 * Resolved by `app_private.touch_web_session` (absolute expiry `expires_at`, idle timeout from
 * `last_seen_at`); revoked server-side by setting `revoked_at`.
 */
export const webSessions = app
  .table(
    "web_sessions",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      tokenHash: text("token_hash").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("web_sessions_token_hash_uq").on(t.tokenHash),
      index("web_sessions_user_idx").on(t.userId),
      check("web_sessions_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
      pgPolicy("web_sessions_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("web_sessions_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("web_sessions_owner_update", {
        for: "update",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/**
 * One-time codes for email sign-in (ADR-0015 §2a). Before an account exists, so not user-owned:
 * the app role cannot read the table and uses `app_private.issue_email_code` /
 * `app_private.redeem_email_code`. Only keyed hashes of the email and the code are stored.
 */
export const emailCodes = app
  .table(
    "email_codes",
    {
      id: id(),
      emailHash: text("email_hash").notNull(),
      codeHash: text("code_hash").notNull(),
      attempts: integer("attempts").notNull().default(0),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      consumedAt: timestamp("consumed_at", { withTimezone: true }),
    },
    (t) => [
      index("email_codes_email_idx").on(t.emailHash, t.createdAt),
      check("email_codes_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
    ],
  )
  .enableRLS();

/**
 * Verified email addresses (account linking): the primary key makes a verified address belong to
 * exactly one user. An address gets here only by proof — an email code (possession) or a Google
 * sign-in Google is authoritative for. Unverified addresses never do, so they never link
 * accounts. Written only by `app_private.sign_in_identity`; owners may read their own.
 */
export const userEmails = app
  .table(
    "user_emails",
    {
      email: text("email").primaryKey(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      verifiedVia: authProvider("verified_via").notNull(),
      verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("user_emails_user_idx").on(t.userId),
      check("user_emails_normalized", sql`${t.email} = lower(btrim(${t.email}))`),
      pgPolicy("user_emails_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/**
 * Fixed-window rate limit counters for sign-in (per hashed IP, per hashed email). System-only:
 * the app role reaches it through `app_private.hit_rate_limit`. Keys are keyed hashes, never raw
 * addresses or IPs.
 */
export const rateLimits = app
  .table(
    "rate_limits",
    {
      bucket: text("bucket").notNull(),
      windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
      hits: integer("hits").notNull().default(0),
    },
    (t) => [
      primaryKey({ columns: [t.bucket, t.windowStart] }),
      index("rate_limits_window_idx").on(t.windowStart),
    ],
  )
  .enableRLS();
