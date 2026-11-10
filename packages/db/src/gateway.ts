import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

type Channel = "whatsapp" | "web" | "telegram";

export interface InboundRecord {
  channel: Channel;
  shard: number;
  /** Sender on the channel (E.164 or LID). */
  sender: string;
  groupExternalId?: string;
  channelMessageId: string;
  text: string;
  media: unknown[];
  replyToChannelMessageId?: string;
  forwarded: boolean;
  addressedToRift: boolean;
  /** An emoji reaction to `replyToChannelMessageId` rather than a message. */
  reaction?: string;
  sentAt: Date;
}

export interface RecordedInbound {
  userId: string | null;
  conversationId: string;
  messageId: string;
  isNew: boolean;
}

/**
 * Stores an inbound message from a known sender (verified identity, or a confirmed group).
 * Returns null for unknown senders: nothing is stored about them.
 */
export async function recordInbound(tx: Tx, m: InboundRecord): Promise<RecordedInbound | null> {
  const r = await tx.execute(sql`select * from app_private.gw_record_inbound(
    ${m.channel}::app.channel, ${m.shard}, ${m.sender}, ${m.groupExternalId ?? null},
    ${m.channelMessageId}, ${m.text}, ${JSON.stringify(m.media)}::jsonb, ${m.replyToChannelMessageId ?? null},
    ${m.forwarded}, ${m.addressedToRift}, ${m.sentAt.toISOString()}::timestamptz, ${uuidv7()}::uuid, ${uuidv7()}::uuid,
    ${m.reaction ?? null})`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    userId: (row["user_id"] as string | null) ?? null,
    conversationId: row["conversation_id"] as string,
    messageId: row["message_id"] as string,
    isNew: row["is_new"] === true,
  };
}

/**
 * Opens a verified sender's own chat without storing a message (right after their number is
 * linked), so turns that start before they write again have a conversation. Returns its id, or
 * null for a sender who isn't a verified identity.
 */
export async function openChat(
  tx: Tx,
  c: { channel: Channel; shard: number; sender: string },
): Promise<string | null> {
  const r = await tx.execute(sql`select app_private.gw_open_chat(
    ${c.channel}::app.channel, ${c.shard}, ${c.sender}, ${uuidv7()}::uuid) as id`);
  return (r.rows[0]?.["id"] as string | null | undefined) ?? null;
}

/** Where an edit or delete happened: the sender, and the group if it was in one. */
export interface ChangeTarget {
  channel: Channel;
  shard: number;
  sender: string;
  groupExternalId?: string;
  /** The channel id of the message that was edited or deleted. */
  channelMessageId: string;
}

export interface InboundEdit extends ChangeTarget {
  /** The edit's own channel id; makes a redelivered edit a no-op. */
  editId: string;
  text: string;
  /** The edited text @-mentions Rift (groups). */
  addressedToRift: boolean;
  sentAt: Date;
}

export interface RecordedEdit {
  userId: string | null;
  conversationId: string;
  messageId: string;
  /**
   * `updated`: not answered yet, so the stored text was replaced. `recorded`: already answered, so
   * the new text was stored as its own message. `duplicate`: this edit was recorded before.
   */
  outcome: "updated" | "recorded" | "duplicate";
  addressedToRift: boolean;
}

/**
 * Applies an edit by the message's own author, from a known sender or confirmed group. Returns
 * null when Rift doesn't have the message (or isn't allowed to store it).
 */
export async function recordEdit(tx: Tx, e: InboundEdit): Promise<RecordedEdit | null> {
  const r = await tx.execute(sql`select * from app_private.gw_edit_inbound(
    ${e.channel}::app.channel, ${e.shard}, ${e.sender}, ${e.groupExternalId ?? null},
    ${e.channelMessageId}, ${e.editId}, ${e.text}, ${e.addressedToRift},
    ${e.sentAt.toISOString()}::timestamptz, ${uuidv7()}::uuid)`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    userId: (row["user_id"] as string | null) ?? null,
    conversationId: row["conversation_id"] as string,
    messageId: row["message_id"] as string,
    outcome: row["outcome"] as RecordedEdit["outcome"],
    addressedToRift: row["addressed"] === true,
  };
}

/**
 * "Delete for everyone": wipes Rift's copy (text and media, and any "[edited]" copy), keeping a
 * `deleted_at` marker. Returns how many stored rows were redacted (0 if Rift never had it).
 */
export async function redactInbound(tx: Tx, t: ChangeTarget): Promise<number> {
  const r = await tx.execute(sql`select app_private.gw_redact_inbound(
    ${t.channel}::app.channel, ${t.shard}, ${t.sender}, ${t.groupExternalId ?? null},
    ${t.channelMessageId}) as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * "[connected: Google Calendar]" in the current user's own chat, so the next turn can finish what
 * they asked for (ADR-0019). Run inside `withUser`; false if it isn't their private chat.
 */
export async function noteAppConnected(
  tx: Tx,
  conversationId: string,
  appName: string,
  accountId: string,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.note_app_connected(${conversationId}::uuid, ${appName}, ${accountId}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/** Sets the linked user's time zone from their number's country unless a better source set it. */
export async function guessTimeZone(tx: Tx, phone: string, timeZone: string): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_guess_time_zone(${phone}, ${timeZone}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/** Reply-first fact: has this person (or confirmed group) messaged Rift? (ADR-0002 §3) */
export async function hasMessagedRift(
  tx: Tx,
  channel: Channel,
  externalId: string,
  isGroup: boolean,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_has_messaged(${channel}::app.channel, ${externalId}, ${isGroup}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/** STOP/START state of a sender (OT-002): `unknown` when the number has no identity. */
export type OptState = "unknown" | "in" | "out";

export async function optState(tx: Tx, channel: Channel, externalId: string): Promise<OptState> {
  const r = await tx.execute(
    sql`select app_private.gw_opt_state(${channel}::app.channel, ${externalId}) as s`,
  );
  return r.rows[0]?.["s"] as OptState;
}

/**
 * Records STOP (`out`) or START, `at` the message's own send time. False when the sender has no
 * identity, or for a START sent before the STOP in force (a stale redelivery).
 */
export async function setOptedOut(
  tx: Tx,
  channel: Channel,
  externalId: string,
  out: boolean,
  at: Date,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_set_opted_out(${channel}::app.channel, ${externalId}, ${out},
      ${at.toISOString()}::timestamptz) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export interface ClaimedOutbox {
  id: string;
  userId: string;
  channel: Channel;
  to: string | null;
  groupExternalId: string | null;
  payload: unknown;
  idempotencyKey: string;
  proactive: boolean;
}

/** Claims queued messages for a shard; concurrent gateways never get the same row. */
export async function claimOutbox(tx: Tx, shard: number, limit: number): Promise<ClaimedOutbox[]> {
  const r = await tx.execute(sql`select * from app_private.gw_claim_outbox(${shard}, ${limit})`);
  return r.rows.map((row) => ({
    id: row["id"] as string,
    userId: row["user_id"] as string,
    channel: row["channel"] as Channel,
    to: (row["to_external_id"] as string | null) ?? null,
    groupExternalId: (row["group_external_id"] as string | null) ?? null,
    payload: row["payload"],
    idempotencyKey: row["idempotency_key"] as string,
    proactive: row["proactive"] === true,
  }));
}

export type OutboxResult =
  | { status: "sent"; channelMessageId: string }
  | { status: "queued" | "failed" | "blocked"; error: string };

export async function finishOutbox(tx: Tx, id: string, result: OutboxResult): Promise<void> {
  const channelMessageId = result.status === "sent" ? result.channelMessageId : null;
  const error = result.status === "sent" ? null : result.error;
  await tx.execute(sql`select app_private.gw_finish_outbox(${id}::uuid, ${result.status}::app.outbox_status,
    ${channelMessageId}, ${error}, ${uuidv7()}::uuid)`);
}

export interface MessageMedia {
  /** Rift's message id (`RecordedInbound.messageId`). */
  messageId: string;
  /** The whole `media` array: each attachment's state and box path, never its bytes. */
  media: unknown[];
  /** New message text, e.g. a voice note's transcript; absent keeps the text. */
  text?: string;
  /** Otie already replied with a fixed message, so no turn is needed for it. */
  answered?: boolean;
}

/**
 * Records what the gateway did with an inbound message's attachments (ADR-0014 as built). False
 * when the message is gone or was deleted for everyone in the meantime.
 */
export async function setMessageMedia(tx: Tx, m: MessageMedia): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.gw_set_message_media(${m.messageId}::uuid,
    ${JSON.stringify(m.media)}::jsonb, ${m.text ?? null}, ${m.answered ?? false}) as ok`);
  return r.rows[0]?.["ok"] === true;
}

/**
 * Attachments on this shard still `pending` since before `before` (the gateway lost them): marked
 * failed and returned, so each message can get a turn (ADR-0014 as built).
 */
export async function failStaleMedia(
  tx: Tx,
  shard: number,
  before: Date,
): Promise<Array<{ messageId: string; conversationId: string; userId: string | null }>> {
  const r = await tx.execute(
    sql`select * from app_private.gw_fail_stale_media(${shard}, ${before.toISOString()}::timestamptz)`,
  );
  return r.rows.map((row) => ({
    messageId: row["message_id"] as string,
    conversationId: row["conversation_id"] as string,
    userId: (row["user_id"] as string | null) ?? null,
  }));
}

/** Due reminders across users (ids only); each is then handled in its user's transaction. */
export async function dueReminders(
  tx: Tx,
  until: Date,
  limit: number,
): Promise<Array<{ id: string; userId: string }>> {
  const r = await tx.execute(
    sql`select * from app_private.due_reminders(${until.toISOString()}::timestamptz, ${limit})`,
  );
  return r.rows.map((row) => ({ id: row["id"] as string, userId: row["user_id"] as string }));
}
