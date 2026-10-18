import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { FamilyError } from "./family.js";

/**
 * The School page (ADR-0024): typed wrappers over the `app_private` school functions. "Current
 * user" functions run inside `withUser` and check who may see which child themselves (parents:
 * every child; a child: only themself); the rest are system entry points for the worker and the
 * toolhost. Calendar link URLs go in already encrypted and never come back out to members.
 */

export type SchoolItemKind = "assignment" | "test" | "form" | "announcement" | "grade" | "event";
export type SchoolItemStatus = "due" | "late" | "done";
export type SchoolSourceKind = "calendar" | "mail" | "chat";

/** One item to store (times are instants). */
export interface SchoolItemInput {
  externalId: string;
  kind: SchoolItemKind;
  title: string;
  subject?: string | null;
  dueAt?: Date | null;
  allDay?: boolean;
  status?: SchoolItemStatus | null;
  grade?: string | null;
  signIn?: string | null;
}

export interface SchoolChildRow {
  memberId: string;
  name: string;
  role: "child" | "child_profile";
  colour: string | null;
  schoolLevel: string | null;
  /** The viewer is this child. */
  me: boolean;
}

export interface SchoolItemRow {
  id: string;
  kind: SchoolItemKind;
  title: string;
  subject: string | null;
  dueAt: Date | null;
  allDay: boolean;
  status: SchoolItemStatus | null;
  grade: string | null;
  signIn: string | null;
  sourceKind: SchoolSourceKind;
  sourceLabel: string;
  /** Opens the source; only for the person whose mailbox or chat it came from. */
  sourceLink: string | null;
  mine: boolean;
  firstSeenAt: Date;
  changedAt: Date;
  seenAt: Date;
  /** Its calendar link's last read failed: this is the last good read. */
  stale: boolean;
}

export interface SchoolFeedRow {
  id: string;
  host: string;
  createdAt: Date;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
  lastError: string | null;
}

export interface SchoolState {
  revision: number;
  refreshedAt: Date | null;
  refreshRequestedAt: Date | null;
}

const date = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Turns `RAISE EXCEPTION 'family: <reason>'` into a `FamilyError` (as family.ts does). */
async function guarded<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const m = cause instanceof Error ? /family: (\w+)/.exec(cause.message) : null;
    if (m?.[1]) throw new FamilyError(m[1]);
    throw error;
  }
}

const itemsJson = (items: readonly SchoolItemInput[]) =>
  JSON.stringify(
    items.map((i) => ({
      external_id: i.externalId,
      kind: i.kind,
      title: i.title,
      subject: i.subject ?? null,
      due_at: i.dueAt ? i.dueAt.toISOString() : null,
      all_day: i.allDay ?? false,
      status: i.status ?? null,
      grade: i.grade ?? null,
      sign_in: i.signIn ?? null,
    })),
  );

/** Current user: the children whose page they may open. */
export async function schoolChildren(tx: Tx): Promise<SchoolChildRow[]> {
  const r = await guarded(tx.execute(sql`select * from app_private.school_children()`));
  return r.rows.map((row) => ({
    memberId: row["member_id"] as string,
    name: row["name"] as string,
    role: row["role"] as SchoolChildRow["role"],
    colour: str(row["colour"]),
    schoolLevel: str(row["school_level"]),
    me: row["me"] === true,
  }));
}

/** Current user: one child's items (throws `FamilyError("not_allowed")` for anyone else's). */
export async function schoolItems(tx: Tx, childMemberId: string): Promise<SchoolItemRow[]> {
  const r = await guarded(
    tx.execute(sql`select * from app_private.school_items(${childMemberId}::uuid)`),
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    kind: row["kind"] as SchoolItemKind,
    title: row["title"] as string,
    subject: str(row["subject"]),
    dueAt: date(row["due_at"]),
    allDay: row["all_day"] === true,
    status: (row["status"] as SchoolItemStatus | null) ?? null,
    grade: str(row["grade"]),
    signIn: str(row["sign_in"]),
    sourceKind: row["source_kind"] as SchoolSourceKind,
    sourceLabel: row["source_label"] as string,
    sourceLink: str(row["source_link"]),
    mine: row["mine"] === true,
    firstSeenAt: new Date(row["first_seen_at"] as string),
    changedAt: new Date(row["changed_at"] as string),
    seenAt: new Date(row["seen_at"] as string),
    stale: row["stale"] === true,
  }));
}

/** Current user: the family's School page state. */
export async function schoolState(tx: Tx): Promise<SchoolState> {
  const r = await guarded(tx.execute(sql`select * from app_private.school_state()`));
  const row = r.rows[0] ?? {};
  return {
    revision: Number(row["revision"] ?? 0),
    refreshedAt: date(row["refreshed_at"]),
    refreshRequestedAt: date(row["refresh_requested_at"]),
  };
}

/** Current user: a child's calendar links (host only, never the URL). */
export async function schoolFeeds(tx: Tx, childMemberId: string): Promise<SchoolFeedRow[]> {
  const r = await guarded(
    tx.execute(sql`select * from app_private.school_feeds_state(${childMemberId}::uuid)`),
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    host: row["host"] as string,
    createdAt: new Date(row["created_at"] as string),
    lastOkAt: date(row["last_ok_at"]),
    lastErrorAt: date(row["last_error_at"]),
    lastError: str(row["last_error"]),
  }));
}

/** Current user: ask for fresh data (at most once a minute takes effect). */
export async function requestSchoolRefresh(tx: Tx): Promise<void> {
  await guarded(tx.execute(sql`select app_private.school_request_refresh()`));
}

export type FeedAdd = "added" | "exists" | "too_many";

/** Current user (a parent): add a calendar link, encrypted by the caller and bound to `id`. */
export async function addSchoolFeed(
  tx: Tx,
  input: { id: string; childMemberId: string; envelope: string; urlHash: string; host: string },
): Promise<FeedAdd> {
  const r = await guarded(
    tx.execute(
      sql`select app_private.school_feed_add(${input.id}::uuid, ${input.childMemberId}::uuid, ${input.envelope}, ${input.urlHash}, ${input.host}) as r`,
    ),
  );
  return r.rows[0]?.["r"] as FeedAdd;
}

/** Current user (a parent): remove a calendar link and its items. */
export async function removeSchoolFeed(tx: Tx, feedId: string): Promise<boolean> {
  const r = await guarded(
    tx.execute(sql`select app_private.school_feed_remove(${feedId}::uuid) as r`),
  );
  return r.rows[0]?.["r"] === true;
}

/** Current user: file items about a child from a chat message or a school email. */
export async function fileSchoolItems(
  tx: Tx,
  input: {
    childMemberId: string;
    sourceKind: Exclude<SchoolSourceKind, "calendar">;
    sourceId: string;
    label: string;
    link: string | null;
    items: readonly SchoolItemInput[];
  },
): Promise<number> {
  const r = await guarded(
    tx.execute(
      sql`select app_private.school_file_items(${input.childMemberId}::uuid, ${input.sourceKind}::app.school_source_kind, ${input.sourceId}::uuid, ${input.label}, ${input.link}, ${itemsJson(input.items)}::jsonb) as n`,
    ),
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** System (worker): families due a School refresh, claimed for 10 minutes. */
export async function dueSchoolRefreshes(tx: Tx, limit: number): Promise<string[]> {
  const r = await tx.execute(sql`select * from app_private.school_due_refreshes(${limit})`);
  return r.rows.map((row) => row["household_id"] as string);
}

export interface SchoolFeedToRead {
  id: string;
  childMemberId: string;
  envelope: string;
  timeZone: string;
}

/** System (toolhost): the family's calendar links to read. */
export async function schoolRefreshFeeds(tx: Tx, householdId: string): Promise<SchoolFeedToRead[]> {
  const r = await tx.execute(
    sql`select * from app_private.school_refresh_feeds(${householdId}::uuid)`,
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    childMemberId: row["child_member_id"] as string,
    envelope: row["url_envelope"] as string,
    timeZone: row["time_zone"] as string,
  }));
}

/** System (toolhost): one calendar link's read; a failed read keeps the last items. */
export async function storeSchoolFeed(
  tx: Tx,
  input: { feedId: string; ok: boolean; error?: string; items: readonly SchoolItemInput[] },
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.school_store_feed(${input.feedId}::uuid, ${input.ok}, ${input.error ?? null}, ${itemsJson(input.items)}::jsonb) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** System: the family's parents whose school mail is read. */
export async function schoolMailParents(
  tx: Tx,
  householdId: string,
): Promise<Array<{ userId: string; timeZone: string }>> {
  const r = await tx.execute(
    sql`select * from app_private.school_mail_parents(${householdId}::uuid)`,
  );
  return r.rows.map((row) => ({
    userId: row["user_id"] as string,
    timeZone: row["time_zone"] as string,
  }));
}

/** System (toolhost): a family's refresh finished. */
export async function schoolRefreshed(tx: Tx, householdId: string): Promise<void> {
  await tx.execute(sql`select app_private.school_refreshed(${householdId}::uuid)`);
}

export interface SchoolMailCandidate {
  toolkit: "gmail" | "outlook";
  /** The mailbox's label as read: its address, or a stand-in until that is known. */
  account: string;
  /**
   * The connection read (`connected_accounts.id`, the caller's own): what removal is keyed on. A
   * mail whose connection is gone (removed mid-run) or isn't the caller's is skipped.
   */
  connectionId?: string | null;
  messageId: string;
  label: string;
  link: string | null;
  receivedAt: Date | null;
}

/** Current user (a parent): which candidate emails this run reads, with their refs. */
export async function noteSchoolMail(
  tx: Tx,
  turnId: string,
  mails: readonly SchoolMailCandidate[],
  max: number,
): Promise<Array<{ ref: string; toolkit: string; account: string; messageId: string }>> {
  const json = JSON.stringify(
    mails.map((m) => ({
      toolkit: m.toolkit,
      account: m.account,
      connection: m.connectionId ?? null,
      message_id: m.messageId,
      label: m.label,
      link: m.link,
      received_at: m.receivedAt?.toISOString() ?? null,
    })),
  );
  const r = await guarded(
    tx.execute(
      sql`select * from app_private.school_mail_note(${turnId}::uuid, ${json}::jsonb, ${max})`,
    ),
  );
  return r.rows.map((row) => ({
    ref: row["ref"] as string,
    toolkit: row["toolkit"] as string,
    account: row["account"] as string,
    messageId: row["message_id"] as string,
  }));
}

/** Current user (a parent): the email behind `ref` in run `turnId`, while the run is open. */
export async function schoolMailSource(
  tx: Tx,
  turnId: string,
  ref: string,
): Promise<{ id: string; label: string; link: string | null } | null> {
  const r = await guarded(
    tx.execute(sql`select * from app_private.school_mail_source(${turnId}::uuid, ${ref})`),
  );
  const row = r.rows[0];
  return row
    ? { id: row["id"] as string, label: row["label"] as string, link: str(row["link"]) }
    : null;
}

/** Current user (a parent): the run is over. */
export async function finishSchoolMail(tx: Tx, turnId: string, ok: boolean): Promise<void> {
  await guarded(tx.execute(sql`select app_private.school_mail_finish(${turnId}::uuid, ${ok})`));
}
