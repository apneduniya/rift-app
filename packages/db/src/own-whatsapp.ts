import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * "Your own WhatsApp" (ADR-0030). Portal and toolhost functions run in the person's own RLS
 * session (`withUser`); `gw*` functions are the gateway's system paths (`withSystem`). Auth values
 * are ciphertext envelopes the gateway made; this layer never sees plaintext keys.
 */

/** A refusal from an `own_wa_*` function (`not_allowed`, `no_number`, `unknown_chat`, …). */
export class OwnWaError extends Error {
  constructor(readonly reason: string) {
    super(`own_wa: ${reason}`);
    this.name = "OwnWaError";
  }
}

async function ownWa<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const m = cause instanceof Error ? /own_wa: (\w+)/.exec(cause.message) : null;
    if (m?.[1]) throw new OwnWaError(m[1]);
    throw error;
  }
}

const textArray = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
const uuidArray = (values: readonly string[]) =>
  values.length === 0
    ? sql`'{}'::uuid[]`
    : sql`array[${sql.join(
        values.map((v) => sql`${v}`),
        sql`, `,
      )}]::uuid[]`;
const intArray = (values: readonly (number | null)[]) =>
  sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::integer[]`;

const date = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string | Date);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export type OwnWaStatus = "pairing" | "linked" | "ended";
export type OwnWaMethod = "qr" | "code";
export type OwnWaEndReason =
  | "unlinked"
  | "logged_out"
  | "forbidden"
  | "other_account"
  | "pair_expired"
  /** They left their family (or closed it), or joined another: no longer a parent there. */
  | "left_household"
  /** A parent removed them from the family. */
  | "removed";

export interface OwnWaState {
  status: OwnWaStatus;
  method: OwnWaMethod;
  /** The QR string to draw, only while fresh (60 s). */
  pairingQr: string | null;
  /** The 8-character pairing code, only while fresh. */
  pairingCode: string | null;
  pairingExpiresAt: Date | null;
  linkedAt: Date | null;
  endedAt: Date | null;
  endReason: OwnWaEndReason | null;
}

export interface OwnWaChat {
  id: string;
  name: string;
  size: number | null;
  picked: boolean;
  disconnectedAt: Date | null;
  gapFrom: Date | null;
  gapTo: Date | null;
  messageCount: number;
  lastMessageAt: Date | null;
}

export interface OwnWaMessage {
  chatId: string;
  chatName: string;
  picked: boolean;
  disconnectedAt: Date | null;
  gapFrom: Date | null;
  gapTo: Date | null;
  sender: string;
  fromMe: boolean;
  text: string;
  sentAt: Date;
}

// ---- Portal (current user) ----

/** Starts pairing; parents with a verified WhatsApp number only. Returns the new session id. */
export async function ownWaRequestLink(tx: Tx, method: OwnWaMethod): Promise<string> {
  const r = await ownWa(tx.execute(sql`select app_private.own_wa_request_link(${method}) as s`));
  return r.rows[0]?.["s"] as string;
}

export async function ownWaState(tx: Tx): Promise<OwnWaState | null> {
  const r = await tx.execute(sql`select * from app_private.own_wa_state()`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    status: row["status"] as OwnWaStatus,
    method: row["method"] as OwnWaMethod,
    pairingQr: str(row["pairing_qr"]),
    pairingCode: str(row["pairing_code"]),
    pairingExpiresAt: date(row["pairing_expires_at"]),
    linkedAt: date(row["linked_at"]),
    endedAt: date(row["ended_at"]),
    endReason: str(row["end_reason"]) as OwnWaEndReason | null,
  };
}

export async function ownWaChatsMine(tx: Tx): Promise<OwnWaChat[]> {
  const r = await tx.execute(sql`select * from app_private.own_wa_chats_mine()`);
  return r.rows.map((row) => ({
    id: row["id"] as string,
    name: row["name"] as string,
    size: row["size"] === null ? null : Number(row["size"]),
    picked: row["picked"] === true,
    disconnectedAt: date(row["disconnected_at"]),
    gapFrom: date(row["gap_from"]),
    gapTo: date(row["gap_to"]),
    messageCount: Number(row["message_count"] ?? 0),
    lastMessageAt: date(row["last_message_at"]),
  }));
}

/** The whole set of picked groups (default none). Returns how many are picked. */
export async function ownWaSetPicked(tx: Tx, chatIds: readonly string[]): Promise<number> {
  const r = await ownWa(
    tx.execute(sql`select app_private.own_wa_set_picked(${uuidArray(chatIds)}) as n`),
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** Unlinks: keys wiped, messages kept, chats disconnected. The ended session id, if there was one. */
export async function ownWaUnlink(tx: Tx): Promise<string | null> {
  const r = await ownWa(tx.execute(sql`select app_private.own_wa_unlink() as s`));
  return str(r.rows[0]?.["s"]);
}

/** Deletes saved messages from one chat, or every chat (`null`). Returns how many. */
export async function ownWaForget(tx: Tx, chatId: string | null): Promise<number> {
  const r = await ownWa(tx.execute(sql`select app_private.own_wa_forget(${chatId}::uuid) as n`));
  return Number(r.rows[0]?.["n"] ?? 0);
}

// ---- Toolhost (current user) ----

/** The caller's own stored messages since a time, newest first (at most 500). */
export async function ownWaMessagesForMe(
  tx: Tx,
  opts: { chatId: string | null; since: Date; limit: number },
): Promise<OwnWaMessage[]> {
  const r = await tx.execute(
    sql`select * from app_private.own_wa_messages_for_me(${opts.chatId}::uuid, ${opts.since.toISOString()}::timestamptz, ${opts.limit})`,
  );
  return r.rows.map((row) => ({
    chatId: row["chat_id"] as string,
    chatName: row["chat_name"] as string,
    picked: row["picked"] === true,
    disconnectedAt: date(row["disconnected_at"]),
    gapFrom: date(row["gap_from"]),
    gapTo: date(row["gap_to"]),
    sender: row["sender"] as string,
    fromMe: row["from_me"] === true,
    text: row["text"] as string,
    sentAt: date(row["sent_at"]) as Date,
  }));
}

// ---- Gateway (system) ----

export interface OwnWaSessionRow {
  userId: string;
  sessionId: string;
  lockNo: number;
  status: "pairing" | "linked";
  method: OwnWaMethod;
  /** The person's verified number (E.164): the only account that may link. */
  ownNumber: string | null;
  requestedAt: Date;
}

export async function gwOwnWaSessions(tx: Tx): Promise<OwnWaSessionRow[]> {
  const r = await tx.execute(sql`select * from app_private.gw_own_wa_sessions()`);
  return r.rows.map((row) => ({
    userId: row["user_id"] as string,
    sessionId: row["session_id"] as string,
    lockNo: Number(row["lock_no"]),
    status: row["status"] as "pairing" | "linked",
    method: row["method"] as OwnWaMethod,
    ownNumber: str(row["own_number"]),
    requestedAt: date(row["requested_at"]) as Date,
  }));
}

export async function gwOwnWaAuthGet(
  tx: Tx,
  sessionId: string,
  keys: readonly string[],
): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const r = await tx.execute(
    sql`select * from app_private.gw_own_wa_auth_get(${sessionId}::uuid, ${textArray(keys)})`,
  );
  return new Map(r.rows.map((row) => [row["key"] as string, row["value_ct"] as string]));
}

/** False when refused: the session is no longer pairing or linked (unlinked meanwhile). */
export async function gwOwnWaAuthSet(
  tx: Tx,
  sessionId: string,
  entries: ReadonlyMap<string, string>,
): Promise<boolean> {
  if (entries.size === 0) return true;
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_auth_set(${sessionId}::uuid, ${textArray([...entries.keys()])}, ${textArray([...entries.values()])}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/** The session's wrapped data key (ADR-0030 §3), or null: none yet, or not pairing or linked. */
export async function gwOwnWaAuthKeyGet(tx: Tx, sessionId: string): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_auth_key_get(${sessionId}::uuid) as k`,
  );
  return str(r.rows[0]?.["k"]);
}

/**
 * Keeps a newly made wrapped key unless the session has one already (never replaced). Returns
 * the session's key, which may be another one than `wrapped`, or null when the session ended.
 */
export async function gwOwnWaAuthKeySet(
  tx: Tx,
  sessionId: string,
  wrapped: string,
): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_auth_key_set(${sessionId}::uuid, ${wrapped}) as k`,
  );
  return str(r.rows[0]?.["k"]);
}

export async function gwOwnWaAuthDelete(
  tx: Tx,
  sessionId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  await tx.execute(
    sql`select app_private.gw_own_wa_auth_delete(${sessionId}::uuid, ${textArray(keys)})`,
  );
}

export async function gwOwnWaPairing(
  tx: Tx,
  sessionId: string,
  pairing: { qr: string | null; code: string | null; expiresAt: Date },
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_pairing(${sessionId}::uuid, ${pairing.qr}, ${pairing.code}, ${pairing.expiresAt.toISOString()}::timestamptz) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export type OwnWaLinkResult = "linked" | "other_account" | "gone";

/** Pairing finished with this account number (E.164). */
export async function gwOwnWaLinked(
  tx: Tx,
  sessionId: string,
  number: string,
): Promise<OwnWaLinkResult> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_linked(${sessionId}::uuid, ${number}) as r`,
  );
  return r.rows[0]?.["r"] as OwnWaLinkResult;
}

/** The groups the gateway may store messages from right now. */
export async function gwOwnWaPicked(tx: Tx, sessionId: string): Promise<Set<string>> {
  const r = await tx.execute(
    sql`select j from app_private.gw_own_wa_picked(${sessionId}::uuid) as j`,
  );
  return new Set(r.rows.map((row) => row["j"] as string));
}

export interface OwnWaResume {
  jid: string;
  cursorAt: Date;
  cursorId: string | null;
  gapTo: Date | null;
}

export async function gwOwnWaResume(tx: Tx, sessionId: string): Promise<OwnWaResume[]> {
  const r = await tx.execute(sql`select * from app_private.gw_own_wa_resume(${sessionId}::uuid)`);
  return r.rows.map((row) => ({
    jid: row["jid"] as string,
    cursorAt: date(row["cursor_at"]) as Date,
    cursorId: str(row["cursor_id"]),
    gapTo: date(row["gap_to"]),
  }));
}

export async function gwOwnWaGapClosed(tx: Tx, sessionId: string, jid: string): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_gap_closed(${sessionId}::uuid, ${jid}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export interface OwnWaListedChat {
  jid: string;
  name: string;
  size: number | null;
}

export async function gwOwnWaChatsSync(
  tx: Tx,
  sessionId: string,
  chats: readonly OwnWaListedChat[],
): Promise<number> {
  if (chats.length === 0) return 0;
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_chats_sync(${sessionId}::uuid, ${textArray(chats.map((c) => c.jid))}, ${textArray(chats.map((c) => c.name))}, ${intArray(chats.map((c) => c.size))}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

export interface OwnWaIngest {
  jid: string;
  waId: string;
  sender: string;
  fromMe: boolean;
  text: string;
  sentAt: Date;
}

/** Stores one message; false when refused (chat not picked, session not linked) or a duplicate. */
export async function gwOwnWaIngest(tx: Tx, sessionId: string, m: OwnWaIngest): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_ingest(${sessionId}::uuid, ${m.jid}, ${m.waId}, ${m.sender}, ${m.fromMe}, ${m.text}, ${m.sentAt.toISOString()}::timestamptz) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export async function gwOwnWaRevoke(
  tx: Tx,
  sessionId: string,
  jid: string,
  waId: string,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_revoke(${sessionId}::uuid, ${jid}, ${waId}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export async function gwOwnWaEdit(
  tx: Tx,
  sessionId: string,
  jid: string,
  waId: string,
  text: string,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_edit(${sessionId}::uuid, ${jid}, ${waId}, ${text}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export async function gwOwnWaEnded(
  tx: Tx,
  sessionId: string,
  reason: "logged_out" | "forbidden" | "pair_expired",
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.gw_own_wa_ended(${sessionId}::uuid, ${reason}) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/** Retention sweep: deletes messages older than `days`; ends stale pairings. */
export async function gwOwnWaPurge(tx: Tx, days: number): Promise<number> {
  const r = await tx.execute(sql`select app_private.gw_own_wa_purge(${days}) as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}
