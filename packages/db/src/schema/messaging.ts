import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id, timestamps } from "./common.js";
import { chatGroups } from "./groups.js";
import { channel, households, users } from "./identity.js";

/**
 * A chat on a channel: a user's 1:1 with Rift (`user_id` set) or a group (`group_id` set).
 * The gateway writes through `app_private.gw_*` functions; services read with RLS.
 */
export const conversations = app
  .table(
    "conversations",
    {
      id: id(),
      channel: channel("channel").notNull(),
      shard: integer("shard").notNull().default(0),
      /** The chat's id on the channel: the user's E.164 for 1:1, the group id for groups. */
      externalChatId: text("external_chat_id").notNull(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
      groupId: uuid("group_id").references(() => chatGroups.id, { onDelete: "cascade" }),
      lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      check("conversations_one_owner", sql`num_nonnulls(${t.userId}, ${t.groupId}) = 1`),
      uniqueIndex("conversations_external_uq").on(t.channel, t.shard, t.externalChatId),
      pgPolicy("conversations_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId} or ${t.groupId} in (select app_private.my_group_ids())`,
      }),
    ],
  )
  .enableRLS();

export const messageDirection = app.enum("message_direction", ["inbound", "outbound"]);

/**
 * Messages, in and out. Content is kept for conversation context and deleted with the account;
 * retention defaults are Q13. Group messages are visible only to current group members.
 */
export const messages = app
  .table(
    "messages",
    {
      id: id(),
      conversationId: uuid("conversation_id")
        .notNull()
        .references(() => conversations.id, { onDelete: "cascade" }),
      direction: messageDirection("direction").notNull(),
      /** The channel's message id; unique per conversation so redeliveries are ignored. */
      channelMessageId: text("channel_message_id").notNull(),
      /** Sender on the channel (E.164 or LID) for inbound; null for Rift. */
      senderExternalId: text("sender_external_id"),
      senderUserId: uuid("sender_user_id").references(() => users.id, { onDelete: "set null" }),
      text: text("text").notNull().default(""),
      media: jsonb("media").notNull().default([]),
      replyToChannelMessageId: text("reply_to_channel_message_id"),
      forwarded: boolean("forwarded").notNull().default(false),
      addressedToRift: boolean("addressed_to_rift").notNull().default(true),
      /** An emoji reaction to `replyToChannelMessageId` (text is "[reacted 👍]"), not a message. */
      reaction: text("reaction"),
      /**
       * Set on the "[edited: …]" row recorded when someone edits a message Rift already answered:
       * the channel id of the edited original (so deleting the original redacts this copy too).
       */
      revisionOf: text("revision_of"),
      /** Deleted for everyone by its sender: text and media are wiped, this marker stays. */
      deletedAt: timestamp("deleted_at", { withTimezone: true }),
      turnId: uuid("turn_id"),
      /**
       * Set on an outbound message Otie built from outside content: a school portal read's
       * summary (`school portal`), or an approval card raised in a tainted turn, whose details
       * may quote a page or mail (`approval card`, OT-062). Later turns see it fenced as
       * untrusted, and it taints the history like a forward. Null for everything else.
       */
      untrustedSource: text("untrusted_source"),
      sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("messages_channel_id_uq").on(t.conversationId, t.channelMessageId),
      check(
        "messages_untrusted_source",
        sql`${t.untrustedSource} is null or (${t.direction} = 'outbound' and ${t.untrustedSource} in ('school portal', 'approval card'))`,
      ),
      index("messages_conversation_time_idx").on(t.conversationId, t.sentAt),
      pgPolicy("messages_read", {
        for: "select",
        using: sql`exists (select 1 from app.conversations c where c.id = ${t.conversationId})`,
      }),
      // The worker tags inbound messages with the turn that handles them (only `turn_id` is granted).
      pgPolicy("messages_tag_turn", {
        for: "update",
        using: sql`${t.direction} = 'inbound' and exists (select 1 from app.conversations c where c.id = ${t.conversationId})`,
        withCheck: sql`${t.direction} = 'inbound'`,
      }),
    ],
  )
  .enableRLS();

export const outboxStatus = app.enum("outbox_status", [
  "queued",
  "sending",
  "sent",
  "failed",
  "blocked",
]);

/**
 * Messages waiting to go out. The worker enqueues inside a user's transaction; the gateway
 * claims and delivers. The idempotency key makes a retried turn enqueue once (ADR-0002, ADR-0006).
 */
export const outboxMessages = app
  .table(
    "outbox_messages",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      conversationId: uuid("conversation_id")
        .notNull()
        .references(() => conversations.id, { onDelete: "cascade" }),
      idempotencyKey: text("idempotency_key").notNull(),
      /** `OutboundMessage` from @rift/channels: text plus optional numbered choices. */
      payload: jsonb("payload").notNull(),
      proactive: boolean("proactive").notNull().default(false),
      /** Send no earlier than this (a brief computed early still arrives on the minute). */
      deliverAfter: timestamp("deliver_after", { withTimezone: true }),
      /** The routine run this message delivers, so a "page" reply can find it. */
      runId: uuid("run_id"),
      status: outboxStatus("status").notNull().default("queued"),
      attempts: integer("attempts").notNull().default(0),
      channelMessageId: text("channel_message_id"),
      error: text("error"),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("outbox_idempotency_uq").on(t.idempotencyKey),
      index("outbox_status_idx").on(t.status, t.createdAt),
      pgPolicy("outbox_owner_read", { for: "select", using: sql`${t.userId} = ${currentUserId}` }),
      pgPolicy("outbox_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId} and ${t.status} = 'queued'
        and exists (select 1 from app.conversations c where c.id = ${t.conversationId})`,
      }),
    ],
  )
  .enableRLS();

export const reminderStatus = app.enum("reminder_status", [
  "scheduled",
  "sent",
  "done",
  "cancelled",
]);

/** Reminders to the user themself (ADR-0010 `reminder.self`). */
export const reminders = app
  .table(
    "reminders",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      text: text("text").notNull(),
      dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
      timeZone: text("time_zone").notNull(),
      /** RFC 5545 RRULE for repeating reminders. */
      recurrence: text("recurrence"),
      status: reminderStatus("status").notNull().default("scheduled"),
      createdByTurn: uuid("created_by_turn"),
      ...timestamps,
    },
    (t) => [
      index("reminders_due_idx").on(t.status, t.dueAt),
      pgPolicy("reminders_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/** Lists (shopping, packing). Private, or shared with the household. */
export const lists = app
  .table(
    "lists",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      householdId: uuid("household_id").references(() => households.id, { onDelete: "set null" }),
      name: text("name").notNull(),
      ...timestamps,
    },
    (t) => [
      pgPolicy("lists_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId} or ${t.householdId} in (select app_private.my_household_ids())`,
      }),
      pgPolicy("lists_owner_write", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}
        and (${t.householdId} is null or ${t.householdId} in (select app_private.my_household_ids()))`,
      }),
      // The same household rule as insert: an owner can't move a list into another family.
      pgPolicy("lists_owner_update", {
        for: "update",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}
        and (${t.householdId} is null or ${t.householdId} in (select app_private.my_household_ids()))`,
      }),
    ],
  )
  .enableRLS();

export const listItems = app
  .table(
    "list_items",
    {
      id: id(),
      listId: uuid("list_id")
        .notNull()
        .references(() => lists.id, { onDelete: "cascade" }),
      text: text("text").notNull(),
      done: boolean("done").notNull().default(false),
      addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
      ...timestamps,
    },
    (t) => [
      index("list_items_list_idx").on(t.listId),
      pgPolicy("list_items_via_list", {
        for: "all",
        using: sql`exists (select 1 from app.lists l where l.id = ${t.listId})`,
        withCheck: sql`exists (select 1 from app.lists l where l.id = ${t.listId})`,
      }),
    ],
  )
  .enableRLS();

export const notes = app
  .table(
    "notes",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      text: text("text").notNull(),
      tags: text("tags")
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      /**
       * Saved in a turn that had untrusted content (ADR-0010 §4): note_search then taints the turn
       * it is read in. Null: saved before this was recorded, treated as tainted.
       */
      taintedTurn: boolean("tainted_turn"),
      ...timestamps,
    },
    (t) => [
      index("notes_search_idx").using("gin", sql`to_tsvector('simple', ${t.text})`),
      pgPolicy("notes_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();
