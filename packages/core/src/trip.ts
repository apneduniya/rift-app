/**
 * The Trip page (ADR-0029): pure helpers shared by the model's tools and the portal page, so both
 * say the same thing. Dates are the trip's own local dates (`YYYY-MM-DD`), never instants.
 */

export const TRIP_KINDS = ["flight", "stay", "transport", "activity", "meal", "other"] as const;
export type TripKind = (typeof TRIP_KINDS)[number];
export const TRIP_STATUSES = ["booked", "planned", "free", "cancelled"] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

/** Shown under "Flights and stay"; the rest are "Day by day". */
export const BOOKING_KINDS: readonly TripKind[] = ["flight", "stay", "transport"];
export const isBooking = (kind: string): boolean =>
  (BOOKING_KINDS as readonly string[]).includes(kind);

/** `/signin?next=trip-<uuid>` (a UUID only, never a URL or a name). */
export const TRIP_NEXT = /^trip-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The Luhn checksum every payment card number passes. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

const DIGIT_RUN = /(?:\d[ -]?){12,18}\d/g;

/**
 * A run of 13 to 19 digits (spaces or dashes between allowed) that passes the Luhn check: what a
 * payment card number looks like. A 13-digit e-ticket number usually fails the check (about 1 in
 * 10 would pass it).
 */
export const hasCardNumber = (text: string): boolean =>
  [...text.matchAll(DIGIT_RUN)].some((m) => luhn(m[0].replace(/[ -]/g, "")));

/**
 * A card number must never reach a page children read, so it is hidden in the saved text instead
 * of refusing the save (Adarsh, 2026-10-22): "Paid with 4242 4242 4242 4242" is saved as "Paid
 * with •••• 4242". Only the last four digits stay, as on a receipt, so an e-ticket number that
 * happens to pass the check still says which one it was.
 */
export const hideCardNumbers = (text: string): string =>
  text.replace(DIGIT_RUN, (run) => {
    const digits = run.replace(/[ -]/g, "");
    return luhn(digits) ? `•••• ${digits.slice(-4)}` : run;
  });

const parse = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(parse(d));

/** "Sat 12 Dec". */
export const tripDay = (d: string): string =>
  fmt(d, { weekday: "short", day: "numeric", month: "short" });

/** "Sat 12 to Mon 14 Dec", "Sat 12 Dec", or null when undated. */
export function tripDates(start: string | null, end: string | null): string | null {
  if (!start) return end ? `Until ${tripDay(end)}` : null;
  if (!end || end === start) return tripDay(start);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  const first = sameMonth ? fmt(start, { weekday: "short", day: "numeric" }) : tripDay(start);
  return `${first} to ${tripDay(end)}`;
}

/** "8:40am" from "08:40". */
export function clockText(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const suffix = h < 12 ? "am" : "pm";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, "0")}${suffix}`;
}

/**
 * Symbols families in Singapore and India read without doubt ("$" alone could be any dollar).
 * Anything else is the ISO code ("EUR 120").
 */
const MONEY_PREFIX: Record<string, string> = {
  SGD: "S$",
  USD: "US$",
  MYR: "RM ",
  INR: "₹",
  GBP: "£",
  EUR: "€",
};

/** "S$828", "RM 60.50": whole units when there are no cents. */
export function moneyText(minor: number, currency: string): string {
  const whole = minor % 100 === 0;
  const amount = new Intl.NumberFormat("en-GB", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(minor / 100);
  return `${MONEY_PREFIX[currency] ?? `${currency} `}${amount}`;
}

/** Amount as people say it ("828", "60.5") → minor units, or null. */
export function toMinor(amount: number): number | null {
  if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000) return null;
  return Math.round(amount * 100);
}

export interface PricedItem {
  status: string;
  priceMinor: number | null;
  currency: string | null;
}

/**
 * The budget meter: what is booked so far in the budget's currency. Prices in another currency
 * aren't converted; they're counted as `other` so the page can say so.
 */
export function tripSpent(
  items: readonly PricedItem[],
  currency: string | null,
): { bookedMinor: number; plannedMinor: number; other: number } {
  let bookedMinor = 0;
  let plannedMinor = 0;
  let other = 0;
  for (const i of items) {
    if (i.priceMinor === null || i.status === "cancelled") continue;
    if (!currency || i.currency !== currency) {
      other += 1;
      continue;
    }
    if (i.status === "booked") bookedMinor += i.priceMinor;
    else if (i.status === "planned") plannedMinor += i.priceMinor;
  }
  return { bookedMinor, plannedMinor, other };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The stable key of an item, so the same booking read twice updates one row. */
export function tripItemKey(i: {
  kind: string;
  title: string;
  day?: string | null | undefined;
  reference?: string | null | undefined;
}): string {
  return i.reference
    ? `${i.kind}|ref|${norm(i.reference)}`
    : `${i.kind}|${i.day ?? ""}|${norm(i.title)}`;
}

/** What the page and the model call each status. */
export const TRIP_STATUS_TEXT: Record<TripStatus, string> = {
  booked: "Booked",
  planned: "Not booked yet",
  free: "No booking needed",
  cancelled: "Cancelled",
};
