import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgPolicy,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id, timestamps } from "./common.js";

export const userStatus = app.enum("user_status", ["onboarding", "active", "paused", "deleted"]);

/**
 * The pre-Otie sign-up steps. Kept only so the type is not dropped under existing data; no column
 * uses it since migration 0039 (see `onboardingStep`).
 */
export const legacyOnboardingStep = app.enum("onboarding_step", ["plan", "apps", "whatsapp"]);

/**
 * Where an incomplete account stopped (Otie sign-up, ADR-0015 as built 2026-10-17). Which steps a
 * person goes through depends on their role in the family (apps/web/lib/steps.ts): link WhatsApp,
 * connect accounts, bring an AI plan, what Otie learned, personality and colour, the sharing review
 * (second parent), family invites and school logins (the parent who starts the family). Null once
 * complete.
 */
export const onboardingStep = app.enum("signup_step", [
  "whatsapp",
  "accounts",
  "ai",
  "profile",
  "personality",
  "sharing",
  "family",
  "school",
]);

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
      onboardingStep: onboardingStep("onboarding_step").default("whatsapp"),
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
      /**
       * Set when the last member with an account left (ADR-0021 as built: the admin alone closes
       * the family). The row stays and nobody can join; its box is deleted (`boxes.destroy_requested_at`).
       */
      closedAt: timestamp("closed_at", { withTimezone: true }),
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

/** The pre-Otie role type ("adult"); kept only so the type is not dropped (see `memberRole`). */
export const householdRole = app.enum("household_role", ["adult"]);

/**
 * A family member's role (Otie, 2026-10-17; ADR-0035): one admin (the owner: who started the
 * family, or was handed it), any number of co-admins (parents), adults (grown-ups with their own
 * chat and no parent view), children with their own phone and chat, and young children without
 * a phone, who are profiles the parents manage (no sign-in, no chat).
 */
export const memberRole = app.enum("member_role", [
  "admin",
  "co_admin",
  "adult",
  "child",
  "child_profile",
]);

/** Colours a member picks for the family calendar and pages; unique within a family. */
export const memberColour = app.enum("member_colour", [
  "cinnamon",
  "sage",
  "coral",
  "plum",
  "sky",
  "teal",
  "gold",
  "rose",
]);

/** How Otie talks to this person in their own chat (the worker prompt's style section). */
export const chatStyle = app.enum("chat_style", ["direct", "warm", "playful", "study_buddy"]);

/**
 * How much the daily summary says (Flow A step 9): `full`, or `less` after the person replied
 * "less" (only what needs them, shorter, and nothing on quiet days).
 */
export const summaryLevel = app.enum("summary_level", ["full", "less"]);

/** Local wall-clock "HH:mm", 00:00–23:59. */
const HHMM = "'^([01][0-9]|2[0-3]):[0-5][0-9]$'";

/**
 * Family members (ADR-0021). A member with `user_id` signs in and has their own chat; a child
 * profile has none and is managed by the parents. A person belongs to at most one family. Rows
 * change only through `app_private` functions, except a member's own colour, style and summary
 * choice (column grants).
 */
export const householdMembers = app
  .table(
    "household_members",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
      role: memberRole("role").notNull(),
      /** A child profile's name; members who sign in use their own `users.display_name`. */
      displayName: text("display_name"),
      colour: memberColour("colour"),
      style: chatStyle("style"),
      /** Optional, for children: age in years and/or school level ("P4", "Sec 2", "K2"). */
      age: smallint("age"),
      schoolLevel: text("school_level"),
      /** The daily summary in this person's chat (on by default; ADR-0006 as built). */
      dailySummary: boolean("daily_summary").notNull().default(true),
      /** When it is sent: local "HH:mm" in the person's time zone (6pm by default). */
      summaryAt: text("summary_at").notNull().default("18:00"),
      summaryLevel: summaryLevel("summary_level").notNull().default("full"),
      /**
       * Quiet hours, local "HH:mm" (both or neither; may wrap past midnight): routine updates are
       * not run or sent in them.
       */
      quietStart: text("quiet_start"),
      quietEnd: text("quiet_end"),
      /** Email as a backup channel (stored only; sending by email comes later). */
      emailBackup: boolean("email_backup").notNull().default(false),
      joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("household_members_user_uq").on(t.userId),
      uniqueIndex("household_members_one_admin_uq")
        .on(t.householdId)
        .where(sql`${t.role} = 'admin'`),
      uniqueIndex("household_members_colour_uq").on(t.householdId, t.colour),
      index("household_members_household_idx").on(t.householdId),
      check(
        "household_members_profile_shape",
        sql`(${t.role} = 'child_profile') = (${t.userId} is null)`,
      ),
      check(
        "household_members_profile_named",
        sql`${t.role} <> 'child_profile' or length(btrim(${t.displayName})) between 1 and 40`,
      ),
      check("household_members_summary_at", sql.raw(`summary_at ~ ${HHMM}`)),
      check(
        "household_members_quiet_hours",
        sql.raw(
          `(quiet_start is null) = (quiet_end is null) and (quiet_start is null or (quiet_start ~ ${HHMM} and quiet_end ~ ${HHMM} and quiet_start <> quiet_end))`,
        ),
      ),
      check("household_members_age", sql`${t.age} is null or ${t.age} between 0 and 30`),
      check(
        "household_members_school_level",
        sql`${t.schoolLevel} is null or length(${t.schoolLevel}) between 1 and 40`,
      ),
      check(
        "household_members_study_buddy",
        sql`${t.style} <> 'study_buddy' or ${t.role} in ('child', 'child_profile')`,
      ),
      pgPolicy("household_members_member_read", {
        for: "select",
        using: sql`${t.householdId} in (select app_private.my_household_ids())`,
      }),
      pgPolicy("household_members_self_update", {
        for: "update",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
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
      /**
       * The person sent STOP (OT-002, ADR-0002 §3 as built): nothing queued reaches this number and
       * the send gate refuses it, until they send START. Changed only by the gateway.
       */
      optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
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
      /**
       * Why the last try with this code failed, for the portal to show: `expired` (sent after it
       * ran out) or `taken` (the number is already linked to someone else).
       */
      failure: text("failure"),
      createdAt: timestamps.createdAt,
    },
    (t) => [
      uniqueIndex("link_codes_code_hash_uq").on(t.codeHash),
      check("link_codes_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
      check(
        "link_codes_failure_known",
        sql`${t.failure} is null or ${t.failure} in ('expired', 'taken')`,
      ),
    ],
  )
  .enableRLS();
