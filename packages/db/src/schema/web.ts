import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgPolicy,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id } from "./common.js";
import { users } from "./identity.js";

export const authProvider = app.enum("auth_provider", ["google", "email"]);

/**
 * How a person signs in to the portal (ADR-0011, ADR-0015 §6): their Google account's stable
 * subject id, or their email address (lower case) for email sign-in. Sign-in only — data access
 * lives in `connected_accounts`. Looked up before any session exists through
 * `app_private.resolve_auth_identity`, never read across users.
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
 * Resolved by `app_private.resolve_web_session`; revoked server-side by setting `revoked_at`.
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
