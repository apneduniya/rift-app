import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { connectedAccounts } from "./accounts.js";
import { app, currentUserId, id, timestamps } from "./common.js";
import { householdMembers, users } from "./identity.js";
import { memoryFacts } from "./memory.js";

/**
 * The profile scan (ADR-0023, MVP scope Flow A step 5): Otie reads the last 90 days of one
 * person's own mail and calendars, their own AI plan proposes what it learned, and they confirm,
 * edit or remove each item before anything is saved or shared. Everything here is that person's
 * alone (owner-only RLS); the family sees only what they confirm and save.
 */
export const profileScanStatus = app.enum("profile_scan_status", [
  "queued",
  "reading",
  "extracting",
  "ready",
  "failed",
]);

export const profileKind = app.enum("profile_kind", [
  "child",
  "partner",
  "helper",
  "school",
  "platform",
  "work",
  "regular_event",
  "key_contact",
  "upcoming_date",
]);

export const profileCandidateStatus = app.enum("profile_candidate_status", [
  "proposed",
  "confirmed",
  "removed",
]);

/** The owner only; `parent` also requires the row it hangs off to be the owner's (RLS-visible). */
const ownerOnly = (userId: AnyPgColumn, parent?: ReturnType<typeof sql>) =>
  pgPolicy("owner_all", {
    for: "all",
    using: sql`${userId} = ${currentUserId}`,
    withCheck: parent
      ? sql`${userId} = ${currentUserId} and ${parent}`
      : sql`${userId} = ${currentUserId}`,
  });

export const profileScans = app
  .table(
    "profile_scans",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      status: profileScanStatus("status").notNull().default("queued"),
      /** Set by the worker's sweep when it starts the scan; a lapsed claim is taken again. */
      claimedAt: timestamp("claimed_at", { withTimezone: true }),
      startedAt: timestamp("started_at", { withTimezone: true }),
      finishedAt: timestamp("finished_at", { withTimezone: true }),
      /** Live progress for the page: mails and events read so far, accounts read. */
      mailsRead: integer("mails_read").notNull().default(0),
      eventsRead: integer("events_read").notNull().default(0),
      accountsRead: integer("accounts_read").notNull().default(0),
      /**
       * What the read saw, for the suggested automations: mails that look like bills, and mails or
       * events that look like travel (subject, sender and title keywords; counts only).
       */
      billMails: integer("bill_mails").notNull().default(0),
      travelItems: integer("travel_items").notNull().default(0),
      /** Why it failed, as a short code (`no_plan`, `box_error`, `no_report`, …). */
      error: text("error"),
      /**
       * While the model extracts: each ref it may cite ("m12") → account, mail or event, the
       * provider's id and date. Ids only, never content; cleared when the scan finishes.
       */
      refs: jsonb("refs"),
      turnId: uuid("turn_id"),
      /** When the person saved what they confirmed. */
      savedAt: timestamp("saved_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("profile_scans_one_open_uq")
        .on(t.userId)
        .where(sql`${t.status} in ('queued', 'reading', 'extracting')`),
      index("profile_scans_queued_idx")
        .on(t.createdAt)
        .where(sql`${t.status} = 'queued'`),
      index("profile_scans_user_idx").on(t.userId, t.createdAt),
      check("profile_scans_counts", sql`${t.mailsRead} >= 0 and ${t.eventsRead} >= 0`),
      ownerOnly(t.userId),
    ],
  )
  .enableRLS();

export const profileCandidates = app
  .table(
    "profile_candidates",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      scanId: uuid("scan_id")
        .notNull()
        .references(() => profileScans.id, { onDelete: "cascade" }),
      kind: profileKind("kind").notNull(),
      /** Kind plus the lower-cased name: one row per thing per scan. */
      key: text("key").notNull(),
      /** The validated fields (`ProfileDetailsSchema` in @rift/core). */
      details: jsonb("details").notNull(),
      status: profileCandidateStatus("status").notNull().default("proposed"),
      /** Saved: the child profile it made, and the memory fact. */
      savedAt: timestamp("saved_at", { withTimezone: true }),
      memberId: uuid("member_id").references(() => householdMembers.id, { onDelete: "set null" }),
      factId: uuid("fact_id").references(() => memoryFacts.id, { onDelete: "set null" }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("profile_candidates_scan_key_uq").on(t.scanId, t.key),
      index("profile_candidates_user_idx").on(t.userId, t.status),
      ownerOnly(t.userId, sql`exists (select 1 from app.profile_scans s where s.id = ${t.scanId})`),
    ],
  )
  .enableRLS();

/**
 * Where each candidate was seen: the account, mail or event and the provider's id, with the
 * evidence quote on the source(s) it was found in. Removing an account deletes its rows, and
 * candidates left with none (flow E7).
 */
export const profileCandidateSources = app
  .table(
    "profile_candidate_sources",
    {
      candidateId: uuid("candidate_id")
        .notNull()
        .references(() => profileCandidates.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      /** The account's address (or its stand-in label at scan time), lower-cased. */
      account: text("account").notNull(),
      /**
       * The connection it was read from: removal is keyed on this, since a label read before the
       * address was known changes later. A reconnect re-points it to the new connection; null
       * (rows from before 0059, or a connection deleted some other way) falls back to `account`.
       */
      connectedAccountId: uuid("connected_account_id").references(() => connectedAccounts.id, {
        onDelete: "set null",
      }),
      sourceType: text("source_type").notNull(),
      sourceId: text("source_id").notNull(),
      observedAt: timestamp("observed_at", { withTimezone: true }),
      /**
       * The model's evidence quote. The worker keeps it only where it is found (whitespace and
       * case aside) in this source's own text, and nulls it otherwise (ADR-0023 §5).
       */
      quote: text("quote"),
    },
    (t) => [
      primaryKey({ columns: [t.candidateId, t.sourceType, t.sourceId] }),
      check("profile_candidate_sources_type", sql`${t.sourceType} in ('mail', 'event')`),
      index("profile_candidate_sources_account_idx").on(t.userId, t.account),
      index("profile_candidate_sources_connection_idx").on(t.connectedAccountId),
      ownerOnly(
        t.userId,
        sql`exists (select 1 from app.profile_candidates c where c.id = ${t.candidateId})`,
      ),
    ],
  )
  .enableRLS();
