import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { FamilyError } from "./family.js";

/**
 * Live pages and Family Week (ADR-0022): typed wrappers over the `app_private` week functions.
 * "Current user" functions run inside `withUser` and check membership themselves; the rest are
 * system entry points for the worker, the toolhost and the gateway.
 */

/** One calendar event as the refresher read it (times are instants). */
export interface WeekEventInput {
  id: string;
  title: string | null;
  location: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}

/** An item as the current member may see it. */
export interface WeekItemRow {
  id: string;
  ownerMemberId: string;
  sourceMemberId: string;
  /** The owner before a handover in the last 24 hours ("was Maya's"). */
  previousOwnerMemberId: string | null;
  ownerChangedAt: Date | null;
  /** Null for busy blocks. */
  title: string | null;
  location: string | null;
  busy: boolean;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  toolkit: string;
  /** The account's address, only on the member's own items. */
  account: string | null;
  mine: boolean;
  otieSource: string | null;
  firstSeenAt: Date;
  changedAt: Date;
  seenAt: Date;
  removedAt: Date | null;
  /** Its source's last read failed: this is the last snapshot. */
  stale: boolean;
  /**
   * The family may see it: a family item, or its account is shared with the family as family
   * items right now. False for the rest of a busy/free account, whose titles only its owner sees
   * (`busy` is false for them): never handed over.
   */
  shared: boolean;
  /**
   * A family item (ADR-0022 amendment, 2026-10-21): it was handed over, so the family sees it in
   * full whatever its calendar's sharing level, until its calendar's owner makes it private.
   */
  familyItem: boolean;
}

export interface WeekSourceRow {
  memberId: string;
  toolkit: string;
  account: string | null;
  mine: boolean;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
}

export interface WeekState {
  revision: number;
  refreshedAt: Date | null;
  refreshRequestedAt: Date | null;
}

const date = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string);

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

/**
 * Current user (the account's owner): store one account's read; returns items changed, or null
 * when its connection is gone (removed while it was read): nothing is stored then.
 */
export async function storeWeekAccount(
  tx: Tx,
  input: {
    toolkit: string;
    /** The account's label as read: its address, or a stand-in until that is known. */
    account: string;
    /** The connection read (`connected_accounts.id`, the current user's own): what removal and
     * relabelling are keyed on. */
    connectionId?: string | null;
    from: Date;
    to: Date;
    ok: boolean;
    events: readonly WeekEventInput[];
  },
): Promise<number | null> {
  const items = input.events.map((e) => ({
    id: e.id,
    title: e.title,
    location: e.location,
    starts_at: e.startsAt.toISOString(),
    ends_at: e.endsAt.toISOString(),
    all_day: e.allDay,
  }));
  const r = await guarded(
    tx.execute(
      sql`select app_private.week_store_account(${input.toolkit}, ${input.account}, ${input.from.toISOString()}::timestamptz, ${input.to.toISOString()}::timestamptz, ${input.ok}, ${JSON.stringify(items)}::jsonb, ${input.connectionId ?? null}::uuid) as n`,
    ),
  );
  const n = r.rows[0]?.["n"];
  return n === null || n === undefined ? null : Number(n);
}

/** Current user: their family's items overlapping [from, to), redacted for them. */
export async function weekItems(tx: Tx, from: Date, to: Date): Promise<WeekItemRow[]> {
  const r = await guarded(
    tx.execute(
      sql`select * from app_private.week_items(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
    ),
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    ownerMemberId: row["owner_member_id"] as string,
    sourceMemberId: row["source_member_id"] as string,
    previousOwnerMemberId: (row["previous_owner_member_id"] as string | null) ?? null,
    ownerChangedAt: date(row["owner_changed_at"]),
    title: (row["title"] as string | null) ?? null,
    location: (row["location"] as string | null) ?? null,
    busy: row["busy"] === true,
    startsAt: new Date(row["starts_at"] as string),
    endsAt: new Date(row["ends_at"] as string),
    allDay: row["all_day"] === true,
    toolkit: row["toolkit"] as string,
    account: (row["account"] as string | null) ?? null,
    mine: row["mine"] === true,
    otieSource: (row["otie_source"] as string | null) ?? null,
    firstSeenAt: new Date(row["first_seen_at"] as string),
    changedAt: new Date(row["changed_at"] as string),
    seenAt: new Date(row["seen_at"] as string),
    removedAt: date(row["removed_at"]),
    stale: row["stale"] === true,
    shared: row["shared"] === true,
    familyItem: row["family_item"] === true,
  }));
}

/** Current user: the page's revision and refresh state (doesn't mark it seen). */
export async function weekState(tx: Tx): Promise<WeekState> {
  const r = await guarded(tx.execute(sql`select * from app_private.week_state()`));
  const row = r.rows[0] ?? {};
  return {
    revision: Number(row["revision"] ?? 0),
    refreshedAt: date(row["refreshed_at"]),
    refreshRequestedAt: date(row["refresh_requested_at"]),
  };
}

/** Current user: opening the page. Returns the earlier view the "changed" strip compares with. */
export async function openWeek(tx: Tx): Promise<Date | null> {
  const r = await guarded(tx.execute(sql`select app_private.week_open() as previous`));
  return date(r.rows[0]?.["previous"]);
}

/** Current user: their family's calendar sources and how their last reads went. */
export async function weekSources(tx: Tx): Promise<WeekSourceRow[]> {
  const r = await guarded(tx.execute(sql`select * from app_private.week_sources_state()`));
  return r.rows.map((row) => ({
    memberId: row["member_id"] as string,
    toolkit: row["toolkit"] as string,
    account: (row["account"] as string | null) ?? null,
    mine: row["mine"] === true,
    lastOkAt: date(row["last_ok_at"]),
    lastErrorAt: date(row["last_error_at"]),
  }));
}

/** Current user: ask for fresh data (at most once a minute takes effect). */
export async function requestWeekRefresh(tx: Tx): Promise<void> {
  await guarded(tx.execute(sql`select app_private.week_request_refresh()`));
}

export type HandoverAsk =
  | "asked"
  | "assigned"
  | "not_found"
  | "busy_item"
  | "not_allowed"
  | "bad_member"
  | "same_owner"
  | "no_chat";

/**
 * Current user: ask a member to take an item, or (`toMemberId` is the current user's own member)
 * ask its owner to give it to them. Queues `payload` in the chat of the person whose yes it needs.
 * `approvalId`: the asker's approval being acted on (counted only if it is theirs and approved);
 * for a give of their own calendar's event it also covers removing that event later.
 */
export async function askWeekHandover(
  tx: Tx,
  input: {
    id: string;
    itemId: string;
    toMemberId: string;
    outboxId: string;
    payload: unknown;
    approvalId?: string | null;
  },
): Promise<HandoverAsk> {
  const r = await guarded(
    tx.execute(
      sql`select app_private.week_ask_handover(${input.id}::uuid, ${input.itemId}::uuid, ${input.toMemberId}::uuid, ${input.outboxId}::uuid, ${JSON.stringify(input.payload)}::jsonb, ${input.approvalId ?? null}::uuid) as outcome`,
    ),
  );
  return r.rows[0]?.["outcome"] as HandoverAsk;
}

/** Current user: whether this family member has written to Otie in their own chat. */
export async function weekMemberReachable(tx: Tx, memberId: string): Promise<boolean> {
  const r = await guarded(
    tx.execute(sql`select app_private.week_member_reachable(${memberId}::uuid) as ok`),
  );
  return r.rows[0]?.["ok"] === true;
}

export interface OpenHandover {
  id: string;
  title: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  fromName: string | null;
  askedBy: string | null;
  askerName: string | null;
  /** The new owner if they say yes (the person answering, unless `take`). */
  toName: string | null;
  timeZone: string;
  /** The person answering is the current owner; `toName` asked to take it. */
  take: boolean;
}

/** Gateway: the newest open ask to this person, if any. */
export async function openWeekHandover(tx: Tx, userId: string): Promise<OpenHandover | null> {
  const r = await tx.execute(sql`select * from app_private.week_open_handover(${userId}::uuid)`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row["id"] as string,
    title: (row["title"] as string | null) ?? null,
    startsAt: new Date(row["starts_at"] as string),
    endsAt: new Date(row["ends_at"] as string),
    allDay: row["all_day"] === true,
    fromName: (row["from_name"] as string | null) ?? null,
    askedBy: (row["asked_by"] as string | null) ?? null,
    askerName: (row["asker_name"] as string | null) ?? null,
    toName: (row["to_name"] as string | null) ?? null,
    timeZone: row["time_zone"] as string,
    take: row["take"] === true,
  };
}

/**
 * Gateway and toolhost: the person's yes or no; tells the asker with `payload`. False if no
 * longer open. `via`: where it was answered (chat, or the portal's Asked of you), recorded on the
 * approval a "Give it" makes.
 */
export async function answerWeekHandover(
  tx: Tx,
  input: {
    userId: string;
    handoverId: string;
    yes: boolean;
    outboxId: string;
    payload: unknown;
    via?: "chat" | "portal";
  },
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.week_answer_handover(${input.userId}::uuid, ${input.handoverId}::uuid, ${input.yes}, ${input.outboxId}::uuid, ${JSON.stringify(input.payload)}::jsonb, ${input.via ?? "chat"}::app.grant_via) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/** An open ask waiting for the current user's yes (Home "Asked of you"). */
export interface MyWeekAsk {
  id: string;
  itemId: string;
  /** Null while the item's account isn't shared with the family. */
  title: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  /** The owner when it was asked. */
  fromName: string | null;
  askedBy: string | null;
  askerName: string | null;
  /** The new owner if they say yes (the current user, unless `take`). */
  toName: string | null;
  /** The current user is the owner and `toName` asked to take it ("Give it" / "Keep it"). */
  take: boolean;
}

/** Current user: every open ask waiting for their yes, newest first (at most 20). */
export async function myWeekAsks(tx: Tx): Promise<MyWeekAsk[]> {
  const r = await guarded(tx.execute(sql`select * from app_private.week_my_asks()`));
  return r.rows.map((row) => ({
    id: row["id"] as string,
    itemId: row["item_id"] as string,
    title: (row["title"] as string | null) ?? null,
    startsAt: new Date(row["starts_at"] as string),
    endsAt: new Date(row["ends_at"] as string),
    allDay: row["all_day"] === true,
    fromName: (row["from_name"] as string | null) ?? null,
    askedBy: (row["asked_by"] as string | null) ?? null,
    askerName: (row["asker_name"] as string | null) ?? null,
    toName: (row["to_name"] as string | null) ?? null,
    take: row["take"] === true,
  }));
}

/** An open ask on one of the family's items (Family Week "asked Arjun"). */
export interface WeekOpenAsk {
  id: string;
  itemId: string;
  toMemberId: string;
  /** Whose yes it waits for: the new owner, or the current owner for an "I'll take it". */
  answerMemberId: string;
  askerMemberId: string | null;
}

/** Current user: the open asks on their family's items, newest first. */
export async function weekOpenAsks(tx: Tx): Promise<WeekOpenAsk[]> {
  const r = await guarded(tx.execute(sql`select * from app_private.week_open_asks()`));
  return r.rows.map((row) => ({
    id: row["id"] as string,
    itemId: row["item_id"] as string,
    toMemberId: row["to_member_id"] as string,
    answerMemberId: row["answer_member_id"] as string,
    askerMemberId: (row["asker_member_id"] as string | null) ?? null,
  }));
}

/** Current user: when they last opened Family Week, without recording a view (Home). */
export async function weekLastSeen(tx: Tx): Promise<Date | null> {
  const r = await guarded(tx.execute(sql`select app_private.week_last_seen() as seen`));
  return date(r.rows[0]?.["seen"]);
}

/** Worker: families whose week is due a refresh, claimed for a few minutes. */
export async function dueWeekRefreshes(tx: Tx, limit: number): Promise<string[]> {
  const r = await tx.execute(sql`select * from app_private.week_due_refreshes(${limit})`);
  return r.rows.map((row) => row["household_id"] as string);
}

/** Toolhost: the family's members with accounts, admin first. */
export async function weekRefreshMembers(
  tx: Tx,
  householdId: string,
): Promise<Array<{ userId: string; timeZone: string }>> {
  const r = await tx.execute(
    sql`select * from app_private.week_refresh_members(${householdId}::uuid)`,
  );
  return r.rows.map((row) => ({
    userId: row["user_id"] as string,
    timeZone: row["time_zone"] as string,
  }));
}

/** Toolhost: a refresh of this family finished. */
export async function weekRefreshed(tx: Tx, householdId: string): Promise<void> {
  await tx.execute(sql`select app_private.week_refreshed(${householdId}::uuid)`);
}

/** Worker: accepted handovers whose calendar move is due, claimed for a few minutes. */
export async function dueHandoverSyncs(tx: Tx, limit: number): Promise<string[]> {
  const r = await tx.execute(sql`select * from app_private.week_due_handover_syncs(${limit})`);
  return r.rows.map((row) => row["id"] as string);
}

/** Toolhost: start a handover's calendar move; false if it already started (never run twice). */
export async function beginHandoverSync(tx: Tx, handoverId: string): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.week_begin_handover_sync(${handoverId}::uuid) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

export interface HandoverSyncInfo {
  itemId: string;
  sourceUserId: string;
  toolkit: string;
  account: string;
  externalId: string;
  title: string | null;
  location: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  newUserId: string;
  newConversationId: string | null;
  newTimeZone: string;
  oldConversationId: string | null;
  oldTimeZone: string;
  askedBy: string | null;
  /** The asker's approval of the ask. */
  approvalId: string | null;
  /** "I'll take it": the owner's yes, recorded as their approval when it covers the removal. */
  answerApprovalId: string | null;
  /**
   * The event an approval covers removing: from the asker's own calendar as at the ask, or, for
   * "I'll take it", from the answering owner's own calendar as at their yes.
   */
  remove: { userId: string; toolkit: string; account: string; externalId: string } | null;
}

/** Toolhost: what moving a handed-over event needs. */
export async function handoverSyncInfo(
  tx: Tx,
  handoverId: string,
): Promise<HandoverSyncInfo | null> {
  const r = await tx.execute(
    sql`select * from app_private.week_handover_sync_info(${handoverId}::uuid)`,
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    itemId: row["item_id"] as string,
    sourceUserId: row["source_user_id"] as string,
    toolkit: row["toolkit"] as string,
    account: row["account"] as string,
    externalId: row["external_id"] as string,
    title: (row["title"] as string | null) ?? null,
    location: (row["location"] as string | null) ?? null,
    startsAt: new Date(row["starts_at"] as string),
    endsAt: new Date(row["ends_at"] as string),
    allDay: row["all_day"] === true,
    newUserId: row["new_user_id"] as string,
    newConversationId: (row["new_conversation_id"] as string | null) ?? null,
    newTimeZone: row["new_time_zone"] as string,
    oldConversationId: (row["old_conversation_id"] as string | null) ?? null,
    oldTimeZone: row["old_time_zone"] as string,
    askedBy: (row["asked_by"] as string | null) ?? null,
    approvalId: (row["approval_id"] as string | null) ?? null,
    answerApprovalId: (row["answer_approval_id"] as string | null) ?? null,
    remove: row["remove_source_user_id"]
      ? {
          userId: row["remove_source_user_id"] as string,
          toolkit: row["remove_toolkit"] as string,
          account: row["remove_account"] as string,
          externalId: row["remove_external_id"] as string,
        }
      : null,
  };
}

/** Toolhost: the move ran (with the new event, if one was made) or failed. */
export async function handoverSynced(
  tx: Tx,
  input: {
    handoverId: string;
    ok: boolean;
    moved?: { toolkit: string; account: string; externalId: string };
  },
): Promise<void> {
  const m = input.moved;
  await tx.execute(
    sql`select app_private.week_handover_synced(${input.handoverId}::uuid, ${input.ok}, ${m?.toolkit ?? null}, ${m?.account ?? null}, ${m?.externalId ?? null})`,
  );
}

/** Current user: an event Otie just added, with its source and (by first name) its owner. */
export async function noteOtieEvent(
  tx: Tx,
  input: {
    toolkit: string;
    account: string;
    externalId: string;
    source: string;
    ownerName: string | null;
  },
): Promise<void> {
  await tx.execute(
    sql`select app_private.week_note_otie_event(${input.toolkit}, ${input.account}, ${input.externalId}, ${input.source}, ${input.ownerName})`,
  );
}

export interface ColourDue {
  itemId: string;
  /** Whose calendar the event is on (the write runs as them). */
  userId: string;
  toolkit: string;
  account: string;
  externalId: string;
  /** The owner's palette colour (a `MemberColour`). */
  colour: string;
  /** The owner's first name (their Outlook category is named after them). */
  ownerName: string;
  /** The calendar owner's private chat (the write runs as in it); null if they have none. */
  conversationId: string | null;
}

/** Toolhost: explicitly owned items whose owner colour isn't on their calendar yet. */
export async function weekColoursDue(
  tx: Tx,
  householdId: string,
  limit: number,
): Promise<ColourDue[]> {
  const r = await tx.execute(
    sql`select * from app_private.week_colours_due(${householdId}::uuid, ${limit})`,
  );
  return r.rows.map((row) => ({
    itemId: row["item_id"] as string,
    userId: row["user_id"] as string,
    toolkit: row["toolkit"] as string,
    account: row["account"] as string,
    externalId: row["external_id"] as string,
    colour: row["colour"] as string,
    ownerName: (row["owner_name"] as string | null) ?? "",
    conversationId: (row["conversation_id"] as string | null) ?? null,
  }));
}

/** Toolhost: the colour was written (`note` null) or skipped (`has_guests`, `failed`). */
export async function weekColourDone(
  tx: Tx,
  input: { itemId: string; colour: string; note: string | null },
): Promise<void> {
  await tx.execute(
    sql`select app_private.week_colour_done(${input.itemId}::uuid, ${input.colour}, ${input.note})`,
  );
}

export type MakePrivate = "private" | "not_family" | "not_found";

/**
 * What the line to the previous owner says when the current user makes this family item private
 * (Adarsh, 2026-10-22): its title and time, the maker's first name and the previous owner's time
 * zone. Null when nobody would be told (not their calendar, not a family item, or the previous
 * owner is a profile, the maker, gone, or has never messaged Otie).
 */
export async function weekPrivateNotice(
  tx: Tx,
  itemId: string,
): Promise<{
  title: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  makerName: string | null;
  timeZone: string;
} | null> {
  const r = await guarded(
    tx.execute(sql`select * from app_private.week_private_notice(${itemId}::uuid)`),
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    title: (row["title"] as string | null) ?? null,
    startsAt: new Date(row["starts_at"] as string),
    endsAt: new Date(row["ends_at"] as string),
    allDay: Boolean(row["all_day"]),
    makerName: (row["maker_name"] as string | null) || null,
    timeZone: (row["time_zone"] as string | null) ?? "Asia/Singapore",
  };
}

/**
 * Current user, the calendar's owner: a family item on their calendar goes back to that
 * calendar's sharing level (ADR-0022 amendment, 2026-10-21); open asks for it expire.
 * `not_found`: no such item on one of their own calendars. `notice`: the line for the previous
 * owner (from `weekPrivateNotice`), sent through the outbox only if the database still finds
 * them reachable (2026-10-22).
 */
export async function makeWeekItemPrivate(
  tx: Tx,
  itemId: string,
  notice: { outboxId: string; payload: Record<string, unknown> } | null = null,
): Promise<MakePrivate> {
  const r = await guarded(
    tx.execute(
      sql`select app_private.week_make_private(${itemId}::uuid, ${notice?.outboxId ?? null}::uuid, ${notice ? JSON.stringify(notice.payload) : null}::jsonb) as outcome`,
    ),
  );
  return r.rows[0]?.["outcome"] as MakePrivate;
}
