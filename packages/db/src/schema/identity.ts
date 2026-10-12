import { sql } from "drizzle-orm";
import {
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
import { app, currentUserId, id, timestamps } from "./common.js";

export const userStatus = app.enum("user_status", ["onboarding", "active", "paused", "deleted"]);

/**
 * Where an incomplete account stopped (web sign-up, ADR-0015 §2a): connect an AI plan, connect
 * apps (optional), say hi on WhatsApp. Null once complete.
 */
export const onboardingStep = app.enum("onboarding_step", ["plan", "apps", "whatsapp"]);

/**
 * Where `time_zone` came from, best last: the default, a guess from the WhatsApp number's country,
 * the browser at sign-up, or the person saying so. A weaker source never overwrites a stronger one.
 */
export const timeZoneSource = app.enum("time_zone_source", ["default", "phone", "browser", "user"]);

export const users = app
  .table(
    "users",
    {
      id: id(),
      displayName: text("display_name"),
      timeZone: text("time_zone").notNull().default("Asia/Singapore"),
      timeZoneSource: timeZoneSource("time_zone_source").notNull().default("default"),
      locale: text("locale").notNull().default("en"),
      status: userStatus("status").notNull().default("onboarding"),
      onboardingStep: onboardingStep("onboarding_step").default("plan"),
      /** Last sign-in or setup step while onboarding; setup reminder emails count from here. */
      onboardingActivityAt: timestamp("onboarding_activity_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      /** "Stop reminders" (one-click unsubscribe from setup reminder emails). */
      setupRemindersOffAt: timestamp("setup_reminders_off_at", { withTimezone: true }),
      ...timestamps,
    },
    () => [
      pgPolicy("users_self_read", { for: "select", using: sql`id = ${currentUserId}` }),
      pgPolicy("users_self_insert", { for: "insert", withCheck: sql`id = ${currentUserId}` }),
      pgPolicy("users_self_update", {
        for: "update",
        using: sql`id = ${currentUserId}`,
        withCheck: sql`id = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

export const households = app
  .table(
    "households",
    {
      id: id(),
      name: text("name"),
      ...timestamps,
    },
    (t) => [
      pgPolicy("households_member_read", {
        for: "select",
        using: sql`${t.id} in (select app_private.my_household_ids())`,
      }),
    ],
  )
  .enableRLS();

export const householdRole = app.enum("household_role", ["adult"]);

export const householdMembers = app
  .table(
    "household_members",
    {
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      role: householdRole("role").notNull().default("adult"),
      joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ columns: [t.householdId, t.userId] }),
      index("household_members_user_idx").on(t.userId),
      pgPolicy("household_members_member_read", {
        for: "select",
        using: sql`${t.householdId} in (select app_private.my_household_ids())`,
      }),
    ],
  )
  .enableRLS();

export const channel = app.enum("channel", ["whatsapp", "web", "telegram"]);

/**
 * A way to reach a user. A WhatsApp number is verified only by an inbound message from it
 * (ADR-0015 §1). `shard` is the Rift number that serves it (ADR-0002 §4).
 */
export const channelIdentities = app
  .table(
    "channel_identities",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      channel: channel("channel").notNull(),
      externalId: text("external_id").notNull(),
      shard: integer("shard").notNull().default(0),
      verifiedAt: timestamp("verified_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("channel_identities_external_uq").on(t.channel, t.externalId),
      index("channel_identities_user_idx").on(t.userId),
      pgPolicy("channel_identities_owner", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/**
 * Invite allowlist for the closed beta (DEC-1). Only the hash of the code is stored.
 * Not readable by the app role; checked through `app_private.claim_invite`.
 */
export const invites = app
  .table(
    "invites",
    {
      id: id(),
      codeHash: text("code_hash").notNull(),
      email: text("email"),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      usedAt: timestamp("used_at", { withTimezone: true }),
      usedBy: uuid("used_by").references(() => users.id, { onDelete: "set null" }),
      /** "Save my place" (S1b): optional reminder address, kept only while the hold lasts. */
      holdEmail: text("hold_email"),
      heldUntil: timestamp("held_until", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [uniqueIndex("invites_code_hash_uq").on(t.codeHash)],
  )
  .enableRLS();

export const linkCodePurpose = app.enum("link_code_purpose", ["whatsapp_link"]);

/**
 * Reverse-OTP codes: the user sends the code to Rift from WhatsApp, proving the number
 * (ADR-0015 §1–2). Single use, short-lived, stored as a hash.
 */
export const linkCodes = app
  .table(
    "link_codes",
    {
      id: id(),
      codeHash: text("code_hash").notNull(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      purpose: linkCodePurpose("purpose").notNull(),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      consumedAt: timestamp("consumed_at", { withTimezone: true }),
      createdAt: timestamps.createdAt,
    },
    (t) => [
      uniqueIndex("link_codes_code_hash_uq").on(t.codeHash),
      check("link_codes_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
    ],
  )
  .enableRLS();
