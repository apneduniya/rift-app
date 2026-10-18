import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { connectedAccounts } from "./accounts.js";
import { app, id } from "./common.js";
import { householdMembers, households, users } from "./identity.js";

/**
 * The School page (ADR-0024, on the live pages engine of ADR-0022): one page per child, built from
 * the ways in that need no portal login. Calendar links a parent pasted (`school_feeds`), school
 * mail in the parents' own mailboxes (`school_mail_seen` tracks what was read), and photos or
 * PDFs sent to Otie in chat. Every item is stored once per source (`school_items`) and merged
 * when read.
 *
 * Every table is system-only: RLS forced, no policies, no grants. Members reach them only
 * through `app_private` functions: parents see every child's page, a child with a phone only
 * their own, nobody else anything.
 */
export const schoolItemKind = app.enum("school_item_kind", [
  "assignment",
  "test",
  "form",
  "announcement",
  "grade",
  "event",
]);
export const schoolItemStatus = app.enum("school_item_status", ["due", "late", "done"]);
export const schoolSourceKind = app.enum("school_source_kind", ["calendar", "mail", "chat"]);

/**
 * A child's calendar link (ICS/webcal). The URL is a bearer secret (anyone holding it reads the
 * calendar), so it is stored only as an `@rift/crypto` envelope bound to this row; `url_hash`
 * (SHA-256 of the family id and the URL) stops the same link being added twice. Only `host` is
 * ever shown.
 */
export const schoolFeeds = app
  .table(
    "school_feeds",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      childMemberId: uuid("child_member_id")
        .notNull()
        .references(() => householdMembers.id, { onDelete: "cascade" }),
      urlEnvelope: text("url_envelope").notNull(),
      urlHash: text("url_hash").notNull(),
      host: text("host").notNull(),
      addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
      lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
      /** Why the last read failed, as a short code (`blocked`, `http`, `timeout`, `parse`). */
      lastError: text("last_error"),
    },
    (t) => [
      uniqueIndex("school_feeds_url_uq").on(t.childMemberId, t.urlHash),
      index("school_feeds_household_idx").on(t.householdId),
      check("school_feeds_host", sql`length(${t.host}) between 1 and 253`),
    ],
  )
  .enableRLS();

/**
 * One school item about one child from one source: a calendar entry, something read in a school
 * email, or something read from a photo or PDF sent in chat. `external_id` is unique per child
 * and source; the same work from two sources is two rows, merged on the page.
 */
export const schoolItems = app
  .table(
    "school_items",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      childMemberId: uuid("child_member_id")
        .notNull()
        .references(() => householdMembers.id, { onDelete: "cascade" }),
      kind: schoolItemKind("kind").notNull(),
      title: text("title").notNull(),
      subject: text("subject"),
      /** When it is due, or when it happens (a test, an event). Null for undated items. */
      dueAt: timestamp("due_at", { withTimezone: true }),
      allDay: boolean("all_day").notNull().default(false),
      /** As the source said it (a calendar never says late). */
      status: schoolItemStatus("status"),
      grade: text("grade"),
      /** A form a parent must sign, and where ("Parents Gateway"). */
      signIn: text("sign_in"),
      sourceKind: schoolSourceKind("source_kind").notNull(),
      /** The feed, the mail read, or the chat message it came from. */
      sourceId: uuid("source_id"),
      /** What the page shows: "ManageBac calendar", "Google Classroom email", "Photo in chat". */
      sourceLabel: text("source_label").notNull(),
      /** Opens the source (the email in the mailbox); shown only to `sourceUserId`. */
      sourceLink: text("source_link"),
      /** Whose mailbox or chat it came from (null for calendar links). */
      sourceUserId: uuid("source_user_id").references(() => users.id, { onDelete: "cascade" }),
      externalId: text("external_id").notNull(),
      firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
      changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
      /** The last read of its source that still had it. */
      seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("school_items_source_uq").on(t.childMemberId, t.sourceKind, t.externalId),
      index("school_items_child_idx").on(t.childMemberId, t.dueAt),
      index("school_items_household_idx").on(t.householdId),
      check("school_items_title", sql`length(${t.title}) between 1 and 200`),
    ],
  )
  .enableRLS();

/**
 * School mail already read for the School page, per parent mailbox: never read twice. A read
 * that failed (the model run didn't finish) is retried a few times (`attempts`). `ref` is the
 * short handle the model saw ("m3") in the run `turn_id`.
 */
export const schoolMailSeen = app
  .table(
    "school_mail_seen",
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
       * The mailbox's label when read: its address, or a stand-in until that is known. A read
       * under a new label for the same connection relabels the row.
       */
      account: text("account").notNull(),
      /**
       * The connection the mail was read from. Removing the account deletes by it (and the items
       * filed from the mail); a reconnect re-points it. Null (rows from before 0066, or a
       * connection deleted some other way) falls back to `account`.
       */
      connectedAccountId: uuid("connected_account_id").references(() => connectedAccounts.id, {
        onDelete: "set null",
      }),
      messageId: text("message_id").notNull(),
      turnId: uuid("turn_id"),
      ref: text("ref"),
      label: text("label").notNull(),
      link: text("link"),
      receivedAt: timestamp("received_at", { withTimezone: true }),
      /** `pending` while a run reads it, `done` after. */
      status: text("status").notNull().default("pending"),
      attempts: integer("attempts").notNull().default(1),
      /**
       * When a run took it. Another run takes a pending email only once this run has ended
       * without reading it (cleared) or 30 minutes have passed (a run that died).
       */
      takenAt: timestamp("taken_at", { withTimezone: true }).defaultNow(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("school_mail_seen_uq").on(t.userId, t.toolkit, t.account, t.messageId),
      index("school_mail_seen_turn_idx").on(t.turnId),
      index("school_mail_seen_connection_idx").on(t.connectedAccountId),
      check("school_mail_seen_status", sql`${t.status} in ('pending', 'done')`),
    ],
  )
  .enableRLS();
