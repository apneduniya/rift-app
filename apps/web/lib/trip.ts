import "server-only";
import {
  agoText,
  clockText,
  isBooking,
  moneyText,
  TRIP_STATUS_TEXT,
  tripDates,
  tripDay,
  tripSpent,
} from "@rift/core";
import {
  type Database,
  FamilyError,
  myFamily,
  type TripItemRow,
  tripItems,
  tripTravellers,
  tripView,
  withUser,
} from "@rift/db";

/**
 * The Trip page's data (ADR-0029). The database decides access on every read: everyone in the
 * trip's family sees it, a booking reference only parents and the person it came from. Another
 * family's trip, a made-up id and a malformed id all come back as `private`, so the page never
 * says which.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface TripPerson {
  id: string;
  name: string;
  colour: string | null;
  me: boolean;
}

export interface TripCard {
  id: string;
  kind: TripItemRow["kind"];
  title: string;
  detail: string | null;
  /** "Sat 12 Dec 8:40am to Mon 14 Dec 7:10pm". */
  when: string | null;
  /** Just the time, for a day's list. */
  time: string | null;
  status: TripItemRow["status"];
  statusText: string;
  reference: string | null;
  price: string | null;
  cancelBy: string | null;
  source: string;
  sourceKind: TripItemRow["source"];
  pick: TripPerson | null;
}

export interface TripDayView {
  day: string;
  label: string;
  items: TripCard[];
}

export interface TripView {
  id: string;
  title: string;
  dates: string | null;
  summary: string | null;
  parent: boolean;
  travellers: TripPerson[];
  bookings: TripCard[];
  days: TripDayView[];
  /** Day items with no date yet. */
  undated: TripCard[];
  budget: {
    planned: string;
    booked: string;
    bookedMinor: number;
    plannedMinor: number;
    /** Priced items in another currency, not counted. */
    other: number;
  } | null;
  picks: Array<{ person: TripPerson; item: TripCard | null }>;
  updated: string;
  /** Every booking is booked (and there is at least one). */
  allBooked: boolean;
  /** Something has a price but isn't booked. */
  notBooked: number;
}

export type TripPage = { kind: "private" } | { kind: "trip"; view: TripView };

/**
 * The trips the nav and Home show (integration doc S3, H5): not over yet, by the viewer's own
 * calendar date. A trip is over the day after it ends (or after it starts, with no end). A trip
 * with no dates yet is still being planned, so it counts. Keeps `tripList`'s order (soonest
 * first, undated last).
 */
export function upcomingTrips<T extends { startsOn: string | null; endsOn: string | null }>(
  trips: readonly T[],
  today: string,
): T[] {
  return trips.filter((t) => {
    const last = t.endsOn ?? t.startsOn;
    return last === null || last >= today;
  });
}

/**
 * Home's Trip tile status line (prototype "Hotel booked" / "Hotel not booked yet"). Statuses
 * only: there is no "waiting for your yes" (Book and pay is C2).
 */
export function tripTileStatus(view: Pick<TripView, "bookings" | "allBooked">): string {
  const { bookings } = view;
  if (bookings.length === 0) return "No bookings yet";
  if (view.allBooked) return "Everything’s booked";
  if (bookings.some((b) => b.kind === "stay" && b.status === "planned"))
    return "Stay not booked yet";
  const booked = bookings.filter((b) => b.status === "booked").length;
  return `${booked} of ${bookings.length} bookings booked`;
}

/** The nav's words for a trip: "Penang trip" (or the title, if it already says trip). */
export function tripNavLabel(title: string): { label: string; short: string } {
  const label = /\btrip\b/i.test(title) ? title : `${title} trip`;
  return { label, short: title.trim().split(/\s+/)[0] || title };
}

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

function when(i: TripItemRow): string | null {
  const start = [i.day ? tripDay(i.day) : null, i.atTime ? clockText(i.atTime) : null]
    .filter(Boolean)
    .join(" ");
  const end = [i.endDay ? tripDay(i.endDay) : null, i.endTime ? clockText(i.endTime) : null]
    .filter(Boolean)
    .join(" ");
  return [start, end].filter(Boolean).join(" to ") || null;
}

export async function loadTripPage(
  db: Database,
  userId: string,
  id: string,
  now: Date,
): Promise<TripPage> {
  if (!UUID.test(id)) return { kind: "private" };
  try {
    return await withUser(db, userId, async (tx) => {
      const family = await myFamily(tx);
      if (!family.some((m) => m.userId === userId)) return { kind: "private" as const };
      const [trip, travellers, rows] = await Promise.all([
        tripView(tx, id),
        tripTravellers(tx, id),
        tripItems(tx, id),
      ]);
      const people = new Map<string, TripPerson>(
        family.map((m) => [
          m.id,
          { id: m.id, name: first(m.name), colour: m.colour, me: m.userId === userId },
        ]),
      );
      const card = (i: TripItemRow): TripCard => ({
        id: i.id,
        kind: i.kind,
        title: i.title,
        detail: i.detail,
        when: when(i),
        time: i.atTime ? clockText(i.atTime) : null,
        status: i.status,
        statusText: TRIP_STATUS_TEXT[i.status],
        reference: i.reference,
        price: i.priceMinor !== null && i.currency ? moneyText(i.priceMinor, i.currency) : null,
        cancelBy: i.cancelBy ? tripDay(i.cancelBy) : null,
        source: i.sourceLabel,
        sourceKind: i.source,
        pick: i.pickMemberId ? (people.get(i.pickMemberId) ?? null) : null,
      });
      const bookings = rows.filter((i) => isBooking(i.kind)).map(card);
      const dayRows = rows.filter((i) => !isBooking(i.kind));
      const byDay = new Map<string, TripCard[]>();
      for (const i of dayRows) if (i.day) byDay.set(i.day, [...(byDay.get(i.day) ?? []), card(i)]);
      const days = [...byDay.entries()]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([day, items]) => ({ day, label: tripDay(day), items }));
      const going: TripPerson[] = travellers.map((t) => ({
        id: t.memberId,
        name: first(t.name),
        colour: t.colour,
        me: t.me,
      }));
      const cards = rows.map(card);
      const spent = tripSpent(rows, trip.currency);
      const latest = rows.reduce((d, i) => (i.changedAt > d ? i.changedAt : d), trip.changedAt);
      return {
        kind: "trip" as const,
        view: {
          id: trip.id,
          title: trip.title,
          dates: tripDates(trip.startsOn, trip.endsOn),
          summary: trip.summary,
          parent: trip.parent,
          travellers: going,
          bookings,
          days,
          undated: dayRows.filter((i) => !i.day).map(card),
          budget:
            trip.budgetMinor !== null && trip.currency
              ? {
                  planned: moneyText(trip.budgetMinor, trip.currency),
                  booked: moneyText(spent.bookedMinor, trip.currency),
                  bookedMinor: spent.bookedMinor,
                  plannedMinor: trip.budgetMinor,
                  other: spent.other,
                }
              : null,
          picks: going.map((person) => ({
            person,
            item: cards.find((c) => c.pick?.id === person.id) ?? null,
          })),
          updated: agoText(latest, now),
          allBooked: bookings.length > 0 && bookings.every((b) => b.status === "booked"),
          notBooked: rows.filter((i) => i.status === "planned" && i.priceMinor !== null).length,
        },
      };
    });
  } catch (error) {
    if (error instanceof FamilyError) return { kind: "private" };
    throw error;
  }
}
