import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, id } from "./common.js";
import { householdMembers, households, users } from "./identity.js";

/**
 * The Trip page (ADR-0029, the third live page on ADR-0022's engine): a family's trips, who goes,
 * and one row per booking or day item, filed from booking mail and chat by `trip_save`. Nothing
 * here books or pays (C2 is out of v1).
 *
 * Every table is system-only: RLS forced, no policies, no grants. Members reach them only through
 * `app_private` functions: everyone in the trip's family reads; parents write; a child sets only
 * their own pick. A booking reference is returned only to parents and the person it came from.
 */
export const tripItemKind = app.enum("trip_item_kind", [
  "flight",
  "stay",
  "transport",
  "activity",
  "meal",
  "other",
]);
export const tripItemStatus = app.enum("trip_item_status", [
  "booked",
  "planned",
  "free",
  "cancelled",
]);
export const tripSource = app.enum("trip_source", ["mail", "chat"]);

export const trips = app
  .table(
    "trips",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      title: text("title").notNull(),
      /** Local to the trip (no time zone): what the booking says. */
      startsOn: date("starts_on", { mode: "string" }),
      endsOn: date("ends_on", { mode: "string" }),
      summary: text("summary"),
      /** In minor units of `currency` (cents); null when no budget was given. */
      budgetMinor: bigint("budget_minor", { mode: "number" }),
      currency: text("currency"),
      createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("trips_household_idx").on(t.householdId, t.startsOn),
      check("trips_title", sql`length(${t.title}) between 1 and 80`),
      check("trips_summary", sql`${t.summary} is null or length(${t.summary}) <= 300`),
      check(
        "trips_dates",
        sql`${t.endsOn} is null or ${t.startsOn} is null or ${t.endsOn} >= ${t.startsOn}`,
      ),
      check("trips_budget", sql`${t.budgetMinor} is null or ${t.budgetMinor} >= 0`),
      check("trips_currency", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    ],
  )
  .enableRLS();

/** Who goes: members of the trip's family (removed with the member). */
export const tripTravellers = app
  .table(
    "trip_travellers",
    {
      tripId: uuid("trip_id")
        .notNull()
        .references(() => trips.id, { onDelete: "cascade" }),
      memberId: uuid("member_id")
        .notNull()
        .references(() => householdMembers.id, { onDelete: "cascade" }),
    },
    (t) => [
      primaryKey({ columns: [t.tripId, t.memberId] }),
      index("trip_travellers_member_idx").on(t.memberId),
    ],
  )
  .enableRLS();

/**
 * One booking (flight, stay, transport: "Flights and stay") or day item (activity, meal, other:
 * "Day by day"). `external_id` is the stable key the tool derives (kind and reference, or kind,
 * day and title), so the same booking read twice updates one row.
 */
export const tripItems = app
  .table(
    "trip_items",
    {
      id: id(),
      tripId: uuid("trip_id")
        .notNull()
        .references(() => trips.id, { onDelete: "cascade" }),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      kind: tripItemKind("kind").notNull(),
      title: text("title").notNull(),
      detail: text("detail"),
      day: date("day", { mode: "string" }),
      /** Local wall time "HH:MM" at the place. */
      atTime: text("at_time"),
      endDay: date("end_day", { mode: "string" }),
      endTime: text("end_time"),
      status: tripItemStatus("status").notNull().default("planned"),
      /** Shown only to parents and the person it came from. */
      reference: text("reference"),
      priceMinor: bigint("price_minor", { mode: "number" }),
      currency: text("currency"),
      /** Free cancellation until (as the booking says). */
      cancelBy: date("cancel_by", { mode: "string" }),
      /** One pick each: at most one item per member per trip. */
      pickMemberId: uuid("pick_member_id").references(() => householdMembers.id, {
        onDelete: "set null",
      }),
      /** Decided by code: `mail` when outside content was in the turn (tainted) or a routine. */
      source: tripSource("source").notNull(),
      sourceLabel: text("source_label").notNull(),
      sourceUserId: uuid("source_user_id").references(() => users.id, { onDelete: "cascade" }),
      externalId: text("external_id").notNull(),
      firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
      changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("trip_items_key_uq").on(t.tripId, t.externalId),
      uniqueIndex("trip_items_pick_uq")
        .on(t.tripId, t.pickMemberId)
        .where(sql`${t.pickMemberId} is not null and ${t.removedAt} is null`),
      index("trip_items_trip_idx").on(t.tripId, t.day),
      index("trip_items_household_idx").on(t.householdId),
      check("trip_items_title", sql`length(${t.title}) between 1 and 120`),
      check("trip_items_detail", sql`${t.detail} is null or length(${t.detail}) <= 200`),
      check("trip_items_reference", sql`${t.reference} is null or length(${t.reference}) <= 40`),
      check(
        "trip_items_times",
        sql`(${t.atTime} is null or ${t.atTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and (${t.endTime} is null or ${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')`,
      ),
      check("trip_items_price", sql`${t.priceMinor} is null or ${t.priceMinor} >= 0`),
      check("trip_items_currency", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    ],
  )
  .enableRLS();
