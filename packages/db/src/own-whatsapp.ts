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
/** Whose phone a link is (ADR-0030, Adarsh 2026-10-22). */
export type OwnWaWhose = "mine" | "child" | "other";
export type OwnWaEndReason =
  | "unlinked"
  | "logged_out"
  | "forbidden"
  /** Old rows only: until 2026-10-22 only the person's own number could link. */
  | "other_account"
  | "pair_expired"
  /** They left their family (or closed it), or joined another: no longer a parent there. */
  | "left_household"
  /** A parent removed them from the family. */
  | "removed"
  /** That WhatsApp account is already linked and live in Otie. */
  | "already_linked"
  /** That was Otie's own number. */
  | "otie_number"
  /** The child whose phone it is left the family or was removed. */
  | "child_left"
  /** A role change (ADR-0035): the linker stopped being a parent, or the child stopped being one. */
  | "role_changed";

/** One linked phone the current user may see (their own, or a child's phone of their family). */
export interface OwnWaLink {
  id: string;
  whose: OwnWaWhose;
  childMemberId: string | null;
  /** The child's name now; null for other phones, or once the child has gone. */
  childName: string | null;
  label: string | null;
  /** The current user linked it (only the linker relinks, and sees the QR or code). */
  mine: boolean;
  /** The linker's name. */
  linkedBy: string;
  status: OwnWaStatus;
  method: OwnWaMethod;
  /** The QR string to draw, only to the linker and only while fresh (60 s). */
  pairingQr: string | null;
  /** The 8-character pairing code, only to the linker and only while fresh. */
  pairingCode: string | null;
  pairingExpiresAt: Date | null;
  linkedAt: Date | null;
  endedAt: Date | null;
  endReason: OwnWaEndReason | null;
}

export interface OwnWaChild {
  memberId: string;
  name: string;
}

export interface OwnWaChat {
  id: string;
  linkId: string;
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
  linkId: string;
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

/** What a parent says when linking another phone. */
export interface OwnWaLinkRequest {
  method: OwnWaMethod;
  whose: OwnWaWhose;
  /** The child (`household_members.id`) when `whose` is `child`. */
  childMemberId?: string | null;
  label?: string | null;
  /** The account's number (E.164) for a pairing code; kept only until linked. Never logged. */
  number?: string | null;
}

/**
 * Links another phone (parents only; any WhatsApp they have in hand, no limit). Returns the new
 * link's id. Refusals: `not_allowed`, `bad_whose`, `unknown_child`, `bad_label`, `bad_number`.
 */
export async function ownWaRequestLink(tx: Tx, req: OwnWaLinkRequest): Promise<string> {
  const r = await ownWa(
    tx.execute(
      sql`select app_private.own_wa_request_link(${req.method}, ${req.whose}, ${req.childMemberId ?? null}::uuid, ${req.label ?? null}, ${req.number ?? null}) as l`,
    ),
  );
  return r.rows[0]?.["l"] as string;
}

/**
 * Re-pairs one of the current user's links: a new session (and data key); its picked groups
 * resume from their cursors once linked. Refusals: `not_allowed`, `unknown_link`,
 * `unknown_child` (that child has left), `bad_number`.
 */
export async function ownWaRelink(
  tx: Tx,
  linkId: string,
  method: OwnWaMethod,
  number: string | null = null,
): Promise<string> {
  const r = await ownWa(
    tx.execute(sql`select app_private.own_wa_relink(${linkId}::uuid, ${method}, ${number}) as l`),
  );
  return r.rows[0]?.["l"] as string;
}

/** The links the current user may see: their own first, then their family's child phones. */
export async function ownWaLinksMine(tx: Tx): Promise<OwnWaLink[]> {
  const r = await tx.execute(sql`select * from app_private.own_wa_links_mine()`);
  return r.rows.map((row) => ({
    id: row["id"] as string,
    whose: row["whose"] as OwnWaWhose,
    childMemberId: str(row["child_member_id"]),
    childName: str(row["child_name"]),
    label: str(row["label"]),
    mine: row["mine"] === true,
    linkedBy: row["linked_by"] as string,
    status: row["status"] as OwnWaStatus,
    method: row["method"] as OwnWaMethod,
    pairingQr: str(row["pairing_qr"]),
    pairingCode: str(row["pairing_code"]),
    pairingExpiresAt: date(row["pairing_expires_at"]),
    linkedAt: date(row["linked_at"]),
    endedAt: date(row["ended_at"]),
    endReason: str(row["end_reason"]) as OwnWaEndReason | null,
  }));
}

/** The children (members and profiles) of the current parent's family, for "whose phone". */
export async function ownWaChildren(tx: Tx): Promise<OwnWaChild[]> {
  const r = await tx.execute(sql`select * from app_private.own_wa_children()`);
  return r.rows.map((row) => ({
    memberId: row["member_id"] as string,
    name: row["name"] as string,
  }));
}

/** Whether the current user may read saved messages: parents only; children never. */
export async function ownWaCanRead(tx: Tx): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.own_wa_can_read() as ok`);
  return r.rows[0]?.["ok"] === true;
}

/** The groups of every link the current user may see. */
export async function ownWaChatsMine(tx: Tx): Promise<OwnWaChat[]> {
  const r = await tx.execute(sql`select * from app_private.own_wa_chats_mine()`);
  return r.rows.map((row) => ({
    id: row["id"] as string,
    linkId: row["link_id"] as string,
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

/** One link's whole set of picked groups (default none). Returns how many are picked. */
export async function ownWaSetPicked(
  tx: Tx,
  linkId: string,
  chatIds: readonly string[],
): Promise<number> {
  const r = await ownWa(
    tx.execute(
      sql`select app_private.own_wa_set_picked(${linkId}::uuid, ${uuidArray(chatIds)}) as n`,
    ),
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * Unlinks one phone: keys wiped, messages kept, chats disconnected. The ended session id, if it
 * was live.
 */
export async function ownWaUnlink(tx: Tx, linkId: string): Promise<string | null> {
  const r = await ownWa(tx.execute(sql`select app_private.own_wa_unlink(${linkId}::uuid) as s`));
  return str(r.rows[0]?.["s"]);
}

/**
 * Deletes one phone's saved messages from one chat, or every chat (`null`; an ended link then goes
 * too). Returns how many messages.
 */
export async function ownWaForget(tx: Tx, linkId: string, chatId: string | null): Promise<number> {
  const r = await ownWa(
    tx.execute(sql`select app_private.own_wa_forget(${linkId}::uuid, ${chatId}::uuid) as n`),
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

// ---- Toolhost (current user) ----

/**
 * Stored messages the caller may read (their own links, and their family's child phones if they
 * are a parent; nothing for children) since a time, newest first (at most 500). `chatIds: null`
 * is every chat.
 */
export async function ownWaMessagesForMe(
  tx: Tx,
  opts: { chatIds: readonly string[] | null; since: Date; limit: number },
): Promise<OwnWaMessage[]> {
  const chats = opts.chatIds === null ? sql`null::uuid[]` : uuidArray(opts.chatIds);
  const r = await tx.execute(
    sql`select * from app_private.own_wa_messages_for_me(${chats}, ${opts.since.toISOString()}::timestamptz, ${opts.limit})`,
  );
  return r.rows.map((row) => ({
    chatId: row["chat_id"] as string,
    linkId: row["link_id"] as string,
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
  linkId: string;
  userId: string;
  sessionId: string;
  lockNo: number;
  status: "pairing" | "linked";
  method: OwnWaMethod;
  /**
   * The number the parent typed for a pairing code (E.164), only while a code pairing waits.
   * Never logged.
   */
  pairingNumber: string | null;
  requestedAt: Date;
}

export async function gwOwnWaSessions(tx: Tx): Promise<OwnWaSessionRow[]> {
  const r = await tx.execute(sql`select * from app_private.gw_own_wa_sessions()`);
  return r.rows.map((row) => ({
    linkId: row["link_id"] as string,
    userId: row["user_id"] as string,
    sessionId: row["session_id"] as string,
    lockNo: Number(row["lock_no"]),
    status: row["status"] as "pairing" | "linked",
    method: row["method"] as OwnWaMethod,
    pairingNumber: str(row["pairing_number"]),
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

export type OwnWaLinkResult = "linked" | "already_linked" | "gone";

/**
 * Pairing finished with this account number (E.164). Any account links, unless it is already
 * linked and live in Otie (`already_linked`: this link ends).
 */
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
  reason: "logged_out" | "forbidden" | "pair_expired" | "otie_number",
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
