import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { connectedAccounts } from "./accounts.js";
import { app, id } from "./common.js";
import { householdMembers, households, users } from "./identity.js";
import { approvalRequests } from "./permissions.js";

/**
 * Live pages (ADR-0022): one stored page model per family and kind, with a stable URL (`/p/week`),
 * a revision, and the refresh state the worker drives. The page renders from stored rows; nothing
 * is recomputed per request and no model is involved.
 *
 * Every table here is system-only: RLS forced, no policies, no grants. Members read and change
 * them only through `app_private` functions, which check membership and per-item visibility on
 * every call (a forwarded URL grants nothing).
 */
export const livePageKind = app.enum("live_page_kind", ["week", "school", "trip"]);

export const livePages = app
  .table(
    "live_pages",
    {
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      kind: livePageKind("kind").notNull(),
      /** Bumped by every change a member could see (refresh with changes, owner change). */
      revision: bigint("revision", { mode: "number" }).notNull().default(0),
      /** The last refresh that finished (some sources may still have failed: see week_sources). */
      refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
      /** Someone asked for fresh data (Refresh button, a stale read by the model). */
      refreshRequestedAt: timestamp("refresh_requested_at", { withTimezone: true }),
      /** A worker took this refresh; another sweep leaves it alone for a few minutes. */
      refreshClaimedAt: timestamp("refresh_claimed_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.householdId, t.kind] })],
  )
  .enableRLS();

/**
 * One connected calendar account of one member, as a source of Family Week: when it last read
 * fine and when it last failed. A failed read keeps that source's last snapshot, shown as stale.
 */
export const weekSources = app
  .table(
    "week_sources",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      toolkit: text("toolkit").notNull(),
      /**
       * The account's label when last read: its address, or a stand-in ("Google Calendar account
       * 1a2b") until the address is known. A read under a new label for the same connection
       * relabels the rows first.
       */
      account: text("account").notNull(),
      /**
       * The connection it is read from. Removal is keyed on it, since the label changes once a
       * stand-in's address is known; a reconnect re-points it. Null (rows from before 0062, or a
       * connection deleted some other way) falls back to `account`.
       */
      connectedAccountId: uuid("connected_account_id").references(() => connectedAccounts.id, {
        onDelete: "set null",
      }),
      lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
      lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("week_sources_uq").on(t.householdId, t.userId, t.toolkit, t.account),
      index("week_sources_connection_idx").on(t.connectedAccountId),
    ],
  )
  .enableRLS();

/**
 * An item on Family Week: a calendar event of a member's account, normalised. Every item has one
 * owner (a member, child profiles included); it starts as the account's owner and changes by a
 * handover or from the page. Items from a busy/free account are stored without title or place.
 */
export const weekItems = app
  .table(
    "week_items",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      /** Whose account the event is on. */
      sourceUserId: uuid("source_user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      toolkit: text("toolkit").notNull(),
      /** The account's label when last read (as in `week_sources`). */
      account: text("account").notNull(),
      /** The connection it was read from (as in `week_sources`): what removal is keyed on. */
      connectedAccountId: uuid("connected_account_id").references(() => connectedAccounts.id, {
        onDelete: "set null",
      }),
      /** The calendar's event id (never shown to people). */
      externalId: text("external_id").notNull(),
      /** Null when the account shares only busy/free. */
      title: text("title"),
      location: text("location"),
      startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
      endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
      allDay: boolean("all_day").notNull().default(false),
      /** Null = the account owner's own membership. */
      ownerMemberId: uuid("owner_member_id").references(() => householdMembers.id, {
        onDelete: "set null",
      }),
      previousOwnerMemberId: uuid("previous_owner_member_id").references(
        () => householdMembers.id,
        { onDelete: "set null" },
      ),
      ownerChangedAt: timestamp("owner_changed_at", { withTimezone: true }),
      /** Otie added it ("Maya's voice note", "school email", "chat"). */
      otieSource: text("otie_source"),
      firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
      /** Title, time, place or owner changed (or new, or removed): the "changed" strip. */
      changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
      /** The last read of its source that still had it. */
      seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
      /**
       * The owner's palette colour last written to the event on its calendar (Google event colour,
       * Outlook category), so each owner change is written once. Set also when the write was
       * skipped; `calendarColourNote` says why (e.g. `has_guests`: never for events with guests).
       */
      calendarColour: text("calendar_colour"),
      calendarColourNote: text("calendar_colour_note"),
      /**
       * A family item (ADR-0022 amendment, Adarsh 2026-10-21): set when a handover changes its
       * owner, so it shows in full to the family whatever its calendar's sharing level, and can be
       * handed on or back. On this row, which follows the event to its new calendar and event id
       * after the move. Cleared only by its calendar's owner (`week_make_private`).
       */
      familyItem: boolean("family_item").notNull().default(false),
    },
    (t) => [
      uniqueIndex("week_items_source_uq").on(
        t.householdId,
        t.sourceUserId,
        t.toolkit,
        t.account,
        t.externalId,
      ),
      index("week_items_household_time_idx").on(t.householdId, t.startsAt),
      index("week_items_connection_idx").on(t.connectedAccountId),
      check("week_items_time", sql`${t.endsAt} >= ${t.startsAt}`),
    ],
  )
  .enableRLS();

/** When each member last opened Family Week: the "changed since you last looked" strip. */
export const weekViews = app
  .table("week_views", {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    /** The view before this one: what the strip compares against while the page is open. */
    previousSeenAt: timestamp("previous_seen_at", { withTimezone: true }),
  })
  .enableRLS();

/**
 * Events Otie put on a calendar (`calendar_add_event`), so Family Week can mark them with their
 * source and owner. Keyed like week_items' source.
 */
export const weekOtieEvents = app
  .table(
    "week_otie_events",
    {
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      toolkit: text("toolkit").notNull(),
      account: text("account").notNull(),
      externalId: text("external_id").notNull(),
      source: text("source").notNull(),
      ownerMemberId: uuid("owner_member_id").references(() => householdMembers.id, {
        onDelete: "set null",
      }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ columns: [t.userId, t.toolkit, t.account, t.externalId] }),
      check("week_otie_events_source", sql`length(${t.source}) between 1 and 80`),
    ],
  )
  .enableRLS();

export const handoverStatus = app.enum("week_handover_status", [
  "asked",
  "accepted",
  "declined",
  "expired",
]);
/**
 * The calendar move of an accepted handover: `pending` until a job takes it, `moving` while one
 * runs (taken at most once: a move that dies there becomes `failed`, never a second event).
 */
export const handoverSync = app.enum("week_handover_sync", [
  "none",
  "pending",
  "moving",
  "done",
  "failed",
]);

/**
 * "Ask someone to take a slot" (MVP scope Part 6 D): the request goes to the other member's own
 * chat; their explicit yes changes the owner. An accepted handover of a calendar event is then
 * written through to the calendars (`sync`), by the toolhost, through the action policy.
 */
export const weekHandovers = app
  .table(
    "week_handovers",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      itemId: uuid("item_id")
        .notNull()
        .references(() => weekItems.id, { onDelete: "cascade" }),
      fromMemberId: uuid("from_member_id").references(() => householdMembers.id, {
        onDelete: "set null",
      }),
      toMemberId: uuid("to_member_id")
        .notNull()
        .references(() => householdMembers.id, { onDelete: "cascade" }),
      askedBy: uuid("asked_by").references(() => users.id, { onDelete: "set null" }),
      /** Whose yes it waits for: the new owner (a "give"), or the current owner when someone asks
       * to take it themselves. Null on rows from before 2026-10-18 = `to_member_id`. */
      answerMemberId: uuid("answer_member_id").references(() => householdMembers.id, {
        onDelete: "cascade",
      }),
      /**
       * The asker's approval of this ask (a card in chat, or their click on Family Week). With the
       * `remove*` columns it also authorises removing exactly that event from the asker's own
       * calendar once the other person says yes (ADR-0010 as built, "covered by approval").
       */
      approvalId: uuid("approval_id").references(() => approvalRequests.id, {
        onDelete: "set null",
      }),
      /**
       * "I'll take it": the current owner's "Give it" (or a short yes to the ask), recorded as an
       * approval answered in chat when the event is on their own calendar. The ask told them it
       * comes off their calendar, so it covers removing exactly that event (`remove*`, captured
       * at the answer), once (ADR-0022 as built, Adarsh 2026-10-18).
       */
      answerApprovalId: uuid("answer_approval_id").references(() => approvalRequests.id, {
        onDelete: "set null",
      }),
      /**
       * The event the approval covers removing: the asker's own, captured at the ask, or, for
       * "I'll take it", the answering owner's own, captured at their yes.
       */
      removeSourceUserId: uuid("remove_source_user_id").references(() => users.id, {
        onDelete: "cascade",
      }),
      removeToolkit: text("remove_toolkit"),
      removeAccount: text("remove_account"),
      removeExternalId: text("remove_external_id"),
      status: handoverStatus("status").notNull().default("asked"),
      sync: handoverSync("sync").notNull().default("none"),
      syncClaimedAt: timestamp("sync_claimed_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      answeredAt: timestamp("answered_at", { withTimezone: true }),
    },
    (t) => [
      index("week_handovers_to_idx").on(t.toMemberId, t.status, t.createdAt),
      index("week_handovers_answer_idx").on(t.answerMemberId, t.status, t.createdAt),
      uniqueIndex("week_handovers_one_open_uq")
        .on(t.itemId)
        .where(sql`${t.status} = 'asked'`),
    ],
  )
  .enableRLS();

/**
 * An event that moved to another member's calendar in a handover: the old copy may still be on
 * the first calendar (its removal can wait for an approval), and refreshes must not bring it back
 * as a second item.
 */
export const weekSuppressed = app
  .table(
    "week_suppressed",
    {
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      sourceUserId: uuid("source_user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      toolkit: text("toolkit").notNull(),
      account: text("account").notNull(),
      externalId: text("external_id").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({
        columns: [t.householdId, t.sourceUserId, t.toolkit, t.account, t.externalId],
      }),
    ],
  )
  .enableRLS();
