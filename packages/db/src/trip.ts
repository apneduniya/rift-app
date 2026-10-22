import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { FamilyError } from "./family.js";

/**
 * The Trip page (ADR-0029): typed wrappers over the `app_private` trip functions. Every one runs
 * as the current user inside `withUser` and checks the family itself: members read their
 * family's trips, parents change them, a child sets only their own pick. Another family's trip
 * and a made-up id both throw `FamilyError("not_allowed")`.
 */

export type TripItemKind = "flight" | "stay" | "transport" | "activity" | "meal" | "other";
export type TripItemStatus = "booked" | "planned" | "free" | "cancelled";
export type TripSource = "mail" | "chat";

/** Bad input or a missing item: `title_needed`, `bad_items`, `no_item`, `picked`. */
export class TripError extends Error {
  constructor(readonly reason: string) {
    super(`trip: ${reason}`);
    this.name = "TripError";
  }
}

export interface TripListRow {
  id: string;
  title: string;
  startsOn: string | null;
  endsOn: string | null;
  summary: string | null;
  budgetMinor: number | null;
  currency: string | null;
  changedAt: Date;
  travellers: number;
  items: number;
}

export interface TripRow {
  id: string;
  title: string;
  startsOn: string | null;
  endsOn: string | null;
  summary: string | null;
  budgetMinor: number | null;
  currency: string | null;
  createdAt: Date;
  changedAt: Date;
  revision: number;
  /** The viewer is the admin or co-admin. */
  parent: boolean;
  /** The viewer's member id. */
  me: string;
}

export interface TripTravellerRow {
  memberId: string;
  name: string;
  role: string;
  colour: string | null;
  me: boolean;
}

export interface TripItemRow {
  id: string;
  kind: TripItemKind;
  title: string;
  detail: string | null;
  day: string | null;
  atTime: string | null;
  endDay: string | null;
  endTime: string | null;
  status: TripItemStatus;
  /** Only for parents and the person it came from. */
  reference: string | null;
  priceMinor: number | null;
  currency: string | null;
  cancelBy: string | null;
  pickMemberId: string | null;
  source: TripSource;
  sourceLabel: string;
  /** It came from the viewer's own mail or chat. */
  mine: boolean;
  firstSeenAt: Date;
  changedAt: Date;
}

/** One item to store; optional fields left out keep what is stored. */
export interface TripItemInput {
  externalId: string;
  kind: TripItemKind;
  title: string;
  detail?: string | null;
  day?: string | null;
  atTime?: string | null;
  endDay?: string | null;
  endTime?: string | null;
  status?: TripItemStatus | null;
  reference?: string | null;
  priceMinor?: number | null;
  currency?: string | null;
  cancelBy?: string | null;
}

export interface TripPatch {
  /** Null creates a trip. */
  id: string | null;
  title?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  summary?: string | null;
  budgetMinor?: number | null;
  currency?: string | null;
  /** Replaces who goes (member ids of the family); left out keeps them. */
  travellers?: readonly string[] | null;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v as string | number);
/** Postgres `date` comes back as a `YYYY-MM-DD` string or a Date at UTC midnight. */
const day = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : String(v).slice(0, 10);

/** Turns `RAISE EXCEPTION 'family: …'` and `'trip: …'` into typed errors. */
async function guarded<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const message = cause instanceof Error ? cause.message : "";
    const f = /family: (\w+)/.exec(message);
    if (f?.[1]) throw new FamilyError(f[1]);
    const t = /trip: (\w+)/.exec(message);
    if (t?.[1]) throw new TripError(t[1]);
    throw error;
  }
}

/** Current user: their family's trips, soonest first. */
export async function tripList(tx: Tx): Promise<TripListRow[]> {
  const r = await guarded(tx.execute(sql`select * from app_private.trip_list()`));
  return r.rows.map((row) => ({
    id: row["id"] as string,
    title: row["title"] as string,
    startsOn: day(row["starts_on"]),
    endsOn: day(row["ends_on"]),
    summary: str(row["summary"]),
    budgetMinor: num(row["budget_minor"]),
    currency: str(row["currency"]),
    changedAt: new Date(row["changed_at"] as string),
    travellers: Number(row["travellers"]),
    items: Number(row["items"]),
  }));
}

/** Current user: one trip's head (throws `not_allowed` for any trip not their family's). */
export async function tripView(tx: Tx, tripId: string): Promise<TripRow> {
  const r = await guarded(tx.execute(sql`select * from app_private.trip_view(${tripId}::uuid)`));
  const row = r.rows[0];
  if (!row) throw new FamilyError("not_allowed");
  return {
    id: row["id"] as string,
    title: row["title"] as string,
    startsOn: day(row["starts_on"]),
    endsOn: day(row["ends_on"]),
    summary: str(row["summary"]),
    budgetMinor: num(row["budget_minor"]),
    currency: str(row["currency"]),
    createdAt: new Date(row["created_at"] as string),
    changedAt: new Date(row["changed_at"] as string),
    revision: Number(row["revision"]),
    parent: row["parent"] === true,
    me: row["me"] as string,
  };
}

export async function tripTravellers(tx: Tx, tripId: string): Promise<TripTravellerRow[]> {
  const r = await guarded(
    tx.execute(sql`select * from app_private.trip_travellers_of(${tripId}::uuid)`),
  );
  return r.rows.map((row) => ({
    memberId: row["member_id"] as string,
    name: row["name"] as string,
    role: row["role"] as string,
    colour: str(row["colour"]),
    me: row["me"] === true,
  }));
}

export async function tripItems(tx: Tx, tripId: string): Promise<TripItemRow[]> {
  const r = await guarded(
    tx.execute(sql`select * from app_private.trip_items_of(${tripId}::uuid)`),
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    kind: row["kind"] as TripItemKind,
    title: row["title"] as string,
    detail: str(row["detail"]),
    day: day(row["day"]),
    atTime: str(row["at_time"]),
    endDay: day(row["end_day"]),
    endTime: str(row["end_time"]),
    status: row["status"] as TripItemStatus,
    reference: str(row["reference"]),
    priceMinor: num(row["price_minor"]),
    currency: str(row["currency"]),
    cancelBy: day(row["cancel_by"]),
    pickMemberId: str(row["pick_member_id"]),
    source: row["source"] as TripSource,
    sourceLabel: row["source_label"] as string,
    mine: row["mine"] === true,
    firstSeenAt: new Date(row["first_seen_at"] as string),
    changedAt: new Date(row["changed_at"] as string),
  }));
}

/** Parents: create or change a trip; returns its id. */
export async function saveTrip(tx: Tx, p: TripPatch): Promise<string> {
  const travellers = p.travellers
    ? sql`${`{${p.travellers.join(",")}}`}::uuid[]`
    : sql`null::uuid[]`;
  const r = await guarded(
    tx.execute(
      sql`select app_private.trip_save(${p.id}::uuid, ${p.title ?? null}::text, ${p.startsOn ?? null}::date, ${p.endsOn ?? null}::date, ${p.summary ?? null}::text, ${p.budgetMinor ?? null}::bigint, ${p.currency ?? null}::text, ${travellers}) as id`,
    ),
  );
  return r.rows[0]?.["id"] as string;
}

/** Parents: upsert items by key; returns how many changed. */
export async function upsertTripItems(
  tx: Tx,
  tripId: string,
  source: TripSource,
  label: string,
  items: readonly TripItemInput[],
): Promise<number> {
  const json = JSON.stringify(
    items.map((i) => ({
      external_id: i.externalId,
      kind: i.kind,
      title: i.title,
      detail: i.detail ?? null,
      day: i.day ?? null,
      at_time: i.atTime ?? null,
      end_day: i.endDay ?? null,
      end_time: i.endTime ?? null,
      status: i.status ?? null,
      reference: i.reference ?? null,
      price_minor: i.priceMinor ?? null,
      currency: i.currency ?? null,
      cancel_by: i.cancelBy ?? null,
    })),
  );
  const r = await guarded(
    tx.execute(
      sql`select app_private.trip_upsert_items(${tripId}::uuid, ${source}::app.trip_source, ${label}, ${json}::jsonb) as n`,
    ),
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** A member's one pick (null clears it): parents for any traveller, a child only their own. */
export async function setTripPick(
  tx: Tx,
  tripId: string,
  itemId: string | null,
  memberId: string,
): Promise<void> {
  await guarded(
    tx.execute(
      sql`select app_private.trip_set_pick(${tripId}::uuid, ${itemId}::uuid, ${memberId}::uuid)`,
    ),
  );
}

/** Parents: take items off a trip; returns how many went. */
export async function removeTripItems(
  tx: Tx,
  tripId: string,
  itemIds: readonly string[],
): Promise<number> {
  const r = await guarded(
    tx.execute(
      sql`select app_private.trip_remove_items(${tripId}::uuid, ${`{${itemIds.join(",")}}`}::uuid[]) as n`,
    ),
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** Parents: delete a trip and everything on it. */
export async function deleteTrip(tx: Tx, tripId: string): Promise<void> {
  await guarded(tx.execute(sql`select app_private.trip_delete(${tripId}::uuid)`));
}

/**
 * Current user: how many trip items in their family were filed from their mail (ADR-0029,
 * Adarsh 2026-10-22). The Connections remove screen counts them for any mailbox, because a trip
 * item doesn't record which mailbox it came from.
 */
export async function tripMailItemCount(tx: Tx): Promise<number> {
  const r = await tx.execute(sql`select app_private.trip_mail_item_count() as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * Current user, removing a mailbox: deletes the trip items filed from their mail now. Returns how
 * many went. Leaving or being removed from the family does the same in the database.
 */
export async function forgetTripMail(tx: Tx): Promise<number> {
  const r = await tx.execute(sql`select app_private.trip_forget_mail() as n`);
  return Number(r.rows[0]?.["n"] ?? 0);
}
