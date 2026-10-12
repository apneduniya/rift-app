import { sql } from "drizzle-orm";
import { index, pgPolicy, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { app, id, timestamps } from "./common.js";
import { channelIdentities, users } from "./identity.js";

/** A WhatsApp group Rift was added to (ADR-0002 §7). */
export const chatGroups = app
  .table(
    "chat_groups",
    {
      id: id(),
      externalId: text("external_id").notNull().unique(),
      name: text("name"),
      addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
      confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
      leftAt: timestamp("left_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      pgPolicy("chat_groups_member_read", {
        for: "select",
        using: sql`${t.id} in (select app_private.my_group_ids())`,
      }),
    ],
  )
  .enableRLS();

/** People tiers from ADR-0010 §5a. */
export const peopleTier = app.enum("people_tier", [
  "household_adult",
  "relative",
  "helper",
  "friend",
  "contact",
  "unknown",
]);

/** Participants of a group; `user_id` only for Rift users. Membership times drive memory visibility. */
export const chatGroupMembers = app
  .table(
    "chat_group_members",
    {
      groupId: uuid("group_id")
        .notNull()
        .references(() => chatGroups.id, { onDelete: "cascade" }),
      identityId: uuid("identity_id").references(() => channelIdentities.id, {
        onDelete: "set null",
      }),
      externalId: text("external_id").notNull(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
      tier: peopleTier("tier").notNull().default("unknown"),
      joinedAt: timestamp("joined_at", { withTimezone: true }).notNull(),
      leftAt: timestamp("left_at", { withTimezone: true }),
    },
    (t) => [
      primaryKey({ columns: [t.groupId, t.externalId] }),
      index("chat_group_members_user_idx").on(t.userId),
      pgPolicy("chat_group_members_member_read", {
        for: "select",
        using: sql`${t.groupId} in (select app_private.my_group_ids())`,
      }),
    ],
  )
  .enableRLS();
