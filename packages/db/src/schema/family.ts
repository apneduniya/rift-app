import { sql } from "drizzle-orm";
import { check, index, pgPolicy, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { app, id } from "./common.js";
import { householdMembers, households, memberRole, users } from "./identity.js";

/**
 * Invitations into a family (ADR-0021): a random single-use token (only its SHA-256 is stored),
 * bound to the family and the intended role (`co_admin`, `adult` or `child`), and to a child profile when
 * a child with a new phone takes over the profile a parent made. Valid 7 days; revocable; resending
 * makes a new invite and blocks the old one (`replaced_by`). Redeemed only by a signed-in person,
 * in one transaction (`app_private.redeem_household_invite`). Admins and co-admins of the family
 * can read their invites; every change goes through `app_private` functions.
 */
export const householdInvites = app
  .table(
    "household_invites",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      tokenHash: text("token_hash").notNull(),
      role: memberRole("role").notNull(),
      /** The child profile this invite turns into a member with a phone, if any. */
      memberId: uuid("member_id").references(() => householdMembers.id, { onDelete: "cascade" }),
      /** Who it is for, as the inviter typed it ("Arjun"); shown on the join page and in E6. */
      inviteeName: text("invitee_name").notNull(),
      invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
      /** Resent: the invite that replaced this one (this one is revoked at the same time). */
      replacedBy: uuid("replaced_by"),
      usedAt: timestamp("used_at", { withTimezone: true }),
      usedBy: uuid("used_by").references(() => users.id, { onDelete: "set null" }),
      /** Flow E6: someone opened the expired link and asked for a new one (asked once). */
      renewalRequestedAt: timestamp("renewal_requested_at", { withTimezone: true }),
      renewalAnsweredAt: timestamp("renewal_answered_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("household_invites_token_hash_uq").on(t.tokenHash),
      index("household_invites_household_idx").on(t.householdId, t.createdAt),
      // As text: the migration that added `adult` (ADR-0035) runs in the same transaction.
      check("household_invites_role", sql`${t.role}::text in ('co_admin', 'adult', 'child')`),
      check(
        "household_invites_profile_is_child",
        sql`${t.memberId} is null or ${t.role} = 'child'`,
      ),
      check("household_invites_name", sql`length(btrim(${t.inviteeName})) between 1 and 40`),
      check("household_invites_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
      pgPolicy("household_invites_manager_read", {
        for: "select",
        using: sql`${t.householdId} in (select app_private.my_managed_household_ids())`,
      }),
    ],
  )
  .enableRLS();
