import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app } from "./common.js";
import { users } from "./identity.js";

/**
 * "Your own WhatsApp" (ADR-0030): a parent's own account linked as a read-only device, the
 * groups they picked, and those groups' messages. Every table is system-only: RLS forced, no
 * policies, no grants. The owner reaches them through `own_wa_*` functions, the gateway through
 * `gw_own_wa_*`, the toolhost through `own_wa_messages_for_me` in the owner's RLS session.
 */

/**
 * One row per person who ever asked to link. `session_id` is new at every pairing: the auth
 * state and its encryption context are bound to it. `lock_no` is the session's advisory-lock
 * number (one gateway per session). The QR string and the pairing code are short-lived (60 s)
 * and readable only by the owner.
 */
export const ownWaLinks = app
  .table(
    "own_wa_links",
    {
      userId: uuid("user_id")
        .primaryKey()
        .references(() => users.id, { onDelete: "cascade" }),
      sessionId: uuid("session_id").notNull().unique(),
      lockNo: integer("lock_no").generatedAlwaysAsIdentity().notNull(),
      status: text("status").notNull(),
      method: text("method").notNull(),
      pairingQr: text("pairing_qr"),
      pairingCode: text("pairing_code"),
      pairingExpiresAt: timestamp("pairing_expires_at", { withTimezone: true }),
      requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
      linkedAt: timestamp("linked_at", { withTimezone: true }),
      endedAt: timestamp("ended_at", { withTimezone: true }),
      endReason: text("end_reason"),
      /**
       * The session's data key, wrapped by KMS (`{k, w}` JSON; ADR-0030 §3). One per session, made
       * by the gateway at its first start; every `own_wa_auth` value is sealed with it locally.
       * Cleared with the keys at unlink and on a new pairing.
       */
      authKey: text("auth_key"),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check("own_wa_links_status", sql`${t.status} in ('pairing', 'linked', 'ended')`),
      check("own_wa_links_method", sql`${t.method} in ('qr', 'code')`),
      check(
        "own_wa_links_end_reason",
        sql`${t.endReason} is null or ${t.endReason} in ('unlinked', 'logged_out', 'forbidden', 'other_account', 'pair_expired', 'left_household', 'removed')`,
      ),
    ],
  )
  .enableRLS();

/**
 * Baileys creds and Signal keys of one personal session, one row per key. `value_ct` is sealed
 * with the session's data key (`own_wa_links.auth_key`) and bound to
 * `{table: "own_wa_auth", session, key}`; rows from before session keys are per-record
 * envelopes. Plaintext exists only in the gateway's memory. Wiped at unlink.
 */
export const ownWaAuth = app
  .table(
    "own_wa_auth",
    {
      sessionId: uuid("session_id").notNull(),
      key: text("key").notNull(),
      valueCt: text("value_ct").notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.sessionId, t.key] })],
  )
  .enableRLS();

/**
 * A group in the person's own WhatsApp. `picked`: Otie may read it. `disconnected_at`: no longer
 * read (unlinked, or unpicked) but what was stored stays. The cursor is the newest stored
 * message, so a relink resumes after it; `gap_from`/`gap_to` is a stretch that may be missing.
 */
export const ownWaChats = app
  .table(
    "own_wa_chats",
    {
      id: uuid("id")
        .primaryKey()
        .default(sql`uuidv7()`),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      jid: text("jid").notNull(),
      name: text("name").notNull(),
      size: integer("size"),
      picked: boolean("picked").notNull().default(false),
      pickedAt: timestamp("picked_at", { withTimezone: true }),
      disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
      cursorAt: timestamp("cursor_at", { withTimezone: true }),
      cursorId: text("cursor_id"),
      gapFrom: timestamp("gap_from", { withTimezone: true }),
      gapTo: timestamp("gap_to", { withTimezone: true }),
      listedAt: timestamp("listed_at", { withTimezone: true }).notNull().defaultNow(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("own_wa_chats_user_jid_uq").on(t.userId, t.jid),
      check("own_wa_chats_group", sql`${t.jid} like '%@g.us'`),
    ],
  )
  .enableRLS();

/**
 * A message from a picked group: text only (secrets redacted), the sender as a display label
 * (never a number), kept 60 days (`gw_own_wa_purge`).
 */
export const ownWaMessages = app
  .table(
    "own_wa_messages",
    {
      id: uuid("id")
        .primaryKey()
        .default(sql`uuidv7()`),
      chatId: uuid("chat_id")
        .notNull()
        .references(() => ownWaChats.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      waId: text("wa_id").notNull(),
      sender: text("sender").notNull(),
      fromMe: boolean("from_me").notNull().default(false),
      text: text("text").notNull(),
      sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
      storedAt: timestamp("stored_at", { withTimezone: true }).notNull().defaultNow(),
      editedAt: timestamp("edited_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("own_wa_messages_chat_wa_uq").on(t.chatId, t.waId),
      index("own_wa_messages_user_sent_idx").on(t.userId, t.sentAt),
      index("own_wa_messages_sent_idx").on(t.sentAt),
      check("own_wa_messages_text_len", sql`char_length(${t.text}) <= 4000`),
    ],
  )
  .enableRLS();
