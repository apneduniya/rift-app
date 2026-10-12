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
    ${m.forwarded}, ${m.addressedToRift}, ${m.sentAt.toISOString()}::timestamptz, ${uuidv7()}::uuid, ${uuidv7()}::uuid)`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    userId: (row["user_id"] as string | null) ?? null,
    conversationId: row["conversation_id"] as string,
    messageId: row["message_id"] as string,
    isNew: row["is_new"] === true,
  };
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
