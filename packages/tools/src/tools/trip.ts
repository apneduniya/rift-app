import {
  clockText,
  hideCardNumbers,
  isBooking,
  moneyText,
  toMinor,
  TRIP_KINDS,
  TRIP_STATUS_TEXT,
  TRIP_STATUSES,
  tripDates,
  tripDay,
  tripItemKey,
  tripSpent,
} from "@rift/core";
import {
  deleteTrip,
  FamilyError,
  type FamilyMemberRow,
  myFamily,
  removeTripItems,
  saveTrip,
  setTripPick,
  TripError,
  type TripItemInput,
  type TripItemRow,
  tripItems,
  tripList,
  type TripListRow,
  tripTravellers,
  tripView,
  type Tx,
  upsertTripItems,
  withUser,
} from "@rift/db";
import { z } from "zod";
import { fail, ok, type ToolContext, type ToolResult } from "../context.js";
import { riftTool } from "../registry.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";
import { NOTICE, untrusted } from "./apps/shared.js";

/**
 * The Trip page for the model (ADR-0029): read a family's trips, and create or change one from
 * booking mail (read with `mail_recent`) or what the family says. Nothing here books, pays or
 * messages anyone. Code decides whether what is filed counts as mail: a tainted turn (outside
 * content in context) or a routine run files as `mail`, whatever the model says.
 */

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const YMD = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("YYYY-MM-DD, local to the trip");
const HHMM = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe("HH:mm, local time at the place");
const CURRENCY = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .describe("The 3-letter code the booking states (SGD, INR, USD…); if it only says $, ask");

const tripArg = z
  .string()
  .min(1)
  .max(80)
  .describe("The trip's title (or id) as trip_summary lists it");

function pageLink(ctx: ToolContext, id: string): string | null {
  return ctx.portalUrl ? `${ctx.portalUrl.replace(/\/$/, "")}/p/trip/${id}` : null;
}

/** A trip by id or title words; one match or a message saying which exist. */
function findTrip(
  trips: readonly TripListRow[],
  wanted: string,
): { ok: true; trip: TripListRow } | { ok: false; error: string } {
  const w = wanted.trim().toLowerCase();
  const exact = trips.filter((t) => t.id === w || t.title.toLowerCase() === w);
  const found = exact.length > 0 ? exact : trips.filter((t) => t.title.toLowerCase().includes(w));
  const one = found.length === 1 ? found[0] : undefined;
  if (one) return { ok: true, trip: one };
  const names = trips.map((t) => t.title).join(", ");
  return {
    ok: false,
    error:
      trips.length === 0
        ? "This family has no trips on Otie yet."
        : found.length > 1
          ? `Which trip? ${found.map((t) => t.title).join(", ")}.`
          : `No trip called "${wanted}". Trips: ${names}.`,
  };
}

/** The family's next trip: the first that hasn't ended, else the latest. */
function nextTrip(trips: readonly TripListRow[], today: string): TripListRow | undefined {
  return trips.find((t) => !t.endsOn || t.endsOn >= today) ?? trips.at(-1);
}

const localToday = (ctx: ToolContext) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ctx.timeZone }).format(ctx.now);

function itemOut(i: TripItemRow, names: Map<string, string>) {
  const when = [
    i.day ? tripDay(i.day) : null,
    i.atTime ? clockText(i.atTime) : null,
    i.endDay || i.endTime
      ? `to ${[i.endDay ? tripDay(i.endDay) : null, i.endTime ? clockText(i.endTime) : null]
          .filter(Boolean)
          .join(" ")}`
      : null,
  ]
    .filter(Boolean)
    .join(" ");
  const pick = i.pickMemberId ? names.get(i.pickMemberId) : undefined;
  return {
    kind: i.kind,
    title: i.title,
    ...(i.detail ? { detail: i.detail } : {}),
    ...(when ? { when } : {}),
    status: TRIP_STATUS_TEXT[i.status],
    ...(i.reference ? { reference: i.reference } : {}),
    ...(i.priceMinor !== null && i.currency ? { price: moneyText(i.priceMinor, i.currency) } : {}),
    ...(i.cancelBy ? { free_cancellation_until: tripDay(i.cancelBy) } : {}),
    ...(pick ? { pick_of: pick } : {}),
    source: i.sourceLabel,
  };
}

export const tripSummary = riftTool({
  name: "trip_summary",
  description:
    "The family's trips and one trip's page: dates, who goes, flights and stay (booked or not, reference), day by day, picks, budget, each with its source, and the page link. Call it first for trip questions and before trip_save on an existing trip. Otie can't book or pay.",
  input: z.strictObject({ trip: tripArg.optional() }),
  policy: untrusted("memory.read"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    try {
      return await withUser(ctx.db, ctx.claims.userId, async (tx) => {
        const family = await myFamily(tx);
        if (!family.some((m) => m.userId === ctx.claims.userId))
          return fail("They're not in a family on Otie yet, so there are no trips.");
        const trips = await tripList(tx);
        const today = localToday(ctx);
        const listed = trips.map((t) => ({
          trip: t.title,
          ...(tripDates(t.startsOn, t.endsOn) ? { dates: tripDates(t.startsOn, t.endsOn) } : {}),
          page: pageLink(ctx, t.id),
        }));
        if (trips.length === 0)
          return ok({
            notice: NOTICE,
            trips: [],
            empty:
              "No trips yet. Otie makes a Trip page from booking mail (flights, hotels) or from what they tell you: use trip_save.",
          });
        let chosen: TripListRow | undefined;
        if (args.trip) {
          const f = findTrip(trips, args.trip);
          if (!f.ok) return fail(f.error);
          chosen = f.trip;
        } else chosen = nextTrip(trips, today);
        if (!chosen) return ok({ notice: NOTICE, trips: listed });
        const [view, travellers, items] = await Promise.all([
          tripView(tx, chosen.id),
          tripTravellers(tx, chosen.id),
          tripItems(tx, chosen.id),
        ]);
        const names = new Map(family.map((m) => [m.id, firstName(m.name)]));
        const spent = tripSpent(items, view.currency);
        return ok({
          notice: NOTICE,
          trips: listed,
          trip: {
            title: view.title,
            ...(tripDates(view.startsOn, view.endsOn)
              ? { dates: tripDates(view.startsOn, view.endsOn) }
              : {}),
            ...(view.summary ? { summary: view.summary } : {}),
            going: travellers.map((t) => firstName(t.name)),
            bookings: items.filter((i) => isBooking(i.kind)).map((i) => itemOut(i, names)),
            day_by_day: items.filter((i) => !isBooking(i.kind)).map((i) => itemOut(i, names)),
            ...(view.budgetMinor !== null && view.currency
              ? {
                  budget: {
                    planned: moneyText(view.budgetMinor, view.currency),
                    booked_so_far: moneyText(spent.bookedMinor, view.currency),
                    ...(spent.other > 0 ? { not_counted_other_currency: spent.other } : {}),
                  },
                }
              : {}),
            page: pageLink(ctx, view.id),
          },
          note: "Otie doesn't book or pay. For something not booked, they book it themselves and forward the confirmation.",
        });
      });
    } catch (error) {
      if (error instanceof FamilyError) return fail("That trip isn't one this person can open.");
      throw error;
    }
  },
});

// Card numbers are hidden in what is saved (`hideCardNumbers`, Adarsh 2026-10-22), not refused:
// done in the run, not as a zod transform, so the input schema still converts to JSON Schema.
const text = (max: number) => z.string().min(1).max(max);
const hide = <T extends string | undefined>(s: T): T =>
  (s === undefined ? s : hideCardNumbers(s)) as T;

const ItemArg = z.strictObject({
  kind: z
    .enum(TRIP_KINDS)
    .describe("flight, stay, transport: Flights and stay; the rest: Day by day"),
  title: text(120),
  detail: text(200).optional().describe("Short: times, seats, rooms, address"),
  day: YMD.optional(),
  time: HHMM.optional(),
  end_day: YMD.optional().describe("Check-out, or the return"),
  end_time: HHMM.optional(),
  status: z
    .enum(TRIP_STATUSES)
    .optional()
    .describe("booked only if a confirmation says so; free: nothing to book"),
  reference: text(40).optional().describe("Booking reference, never a card or passport number"),
  price: z.number().min(0).max(10_000_000).optional().describe("As the booking says, e.g. 828.50"),
  currency: CURRENCY.optional(),
  cancel_by: YMD.optional().describe("Free cancellation until"),
});
type ItemArg = z.infer<typeof ItemArg>;

const toInput = (raw: ItemArg): TripItemInput => {
  const i = {
    ...raw,
    title: hide(raw.title),
    detail: hide(raw.detail),
    reference: hide(raw.reference),
  };
  return {
    externalId: tripItemKey(i),
    kind: i.kind,
    title: i.title.trim(),
    detail: i.detail ?? null,
    day: i.day ?? null,
    atTime: i.time ?? null,
    endDay: i.end_day ?? null,
    endTime: i.end_time ?? null,
    status: i.status ?? null,
    reference: i.reference?.trim() ?? null,
    priceMinor: i.price === undefined ? null : toMinor(i.price),
    currency: i.currency ?? null,
    cancelBy: i.cancel_by ?? null,
  };
};

/** A family member by first name (or full name). */
function member(family: readonly FamilyMemberRow[], name: string): FamilyMemberRow | undefined {
  const w = name.trim().toLowerCase();
  const found = family.filter(
    (m) => m.name.toLowerCase() === w || firstName(m.name).toLowerCase() === w,
  );
  return found.length === 1 ? found[0] : undefined;
}

const SaveArgs = z.strictObject({
  trip: tripArg.optional().describe("An existing trip to change; leave out to create one"),
  title: text(80).optional().describe("Short, e.g. 'Penang'"),
  starts: YMD.optional(),
  ends: YMD.optional(),
  summary: text(300).optional().describe("The short version, one or two sentences"),
  budget: z
    .strictObject({ amount: z.number().min(0).max(10_000_000), currency: CURRENCY })
    .optional(),
  travellers: z
    .array(z.string().min(1).max(60))
    .max(12)
    .optional()
    .describe("First names, or ['everyone']; replaces who goes"),
  items: z.array(ItemArg).max(30).optional().describe("Bookings and day items to add or update"),
  picks: z
    .array(
      z.strictObject({ traveller: z.string().min(1).max(60), item: z.string().min(1).max(120) }),
    )
    .max(12)
    .optional()
    .describe("One pick each: a traveller and an item title on this trip"),
  remove_items: z.array(z.string().min(1).max(120)).max(20).optional().describe("Item titles"),
  remove_trip: z.boolean().optional(),
});
type SaveArgs = z.infer<typeof SaveArgs>;

const PARENT_ONLY =
  "Only a parent can change a trip. A child can only set their own pick (picks with their own name).";

async function save(tx: Tx, ctx: ToolContext, args: SaveArgs): Promise<ToolResult> {
  const family = await myFamily(tx);
  const me = family.find((m) => m.userId === ctx.claims.userId);
  if (!me) return fail("They're not in a family on Otie yet.");
  const parent = me.role === "admin" || me.role === "co_admin";
  const trips = await tripList(tx);
  let tripId: string | null = null;
  if (args.trip) {
    const f = findTrip(trips, args.trip);
    if (!f.ok) return fail(f.error);
    tripId = f.trip.id;
  } else if (args.title) {
    tripId =
      trips.find((t) => t.title.toLowerCase() === args.title?.trim().toLowerCase())?.id ?? null;
  } else return fail("Say which trip (trip), or give a title to create one.");

  const changesTrip =
    args.title !== undefined ||
    args.starts !== undefined ||
    args.ends !== undefined ||
    args.summary !== undefined ||
    args.budget !== undefined ||
    args.travellers !== undefined ||
    (args.items?.length ?? 0) > 0 ||
    (args.remove_items?.length ?? 0) > 0 ||
    args.remove_trip === true;
  if (!parent && (changesTrip || !tripId)) return fail(PARENT_ONLY);
  const removing = (args.remove_items?.length ?? 0) > 0 || args.remove_trip === true;
  if (removing && ctx.claims.run.kind !== "interactive")
    return fail("Routines don't remove anything from a trip.");

  if (args.remove_trip) {
    if (!tripId) return fail("There's no such trip to remove.");
    await deleteTrip(tx, tripId);
    return ok({ removed_trip: true });
  }

  let travellers: string[] | undefined;
  if (args.travellers) {
    if (args.travellers.some((t) => t.toLowerCase() === "everyone")) {
      travellers = family.map((m) => m.id);
    } else {
      const ids = args.travellers.map((n) => member(family, n)?.id);
      const missing = args.travellers.filter((_, i) => !ids[i]);
      if (missing.length > 0)
        return fail(
          `No one in the family called ${missing.join(", ")}. Family: ${family.map((m) => firstName(m.name)).join(", ")}.`,
        );
      travellers = ids as string[];
    }
  }

  // Code decides provenance: outside content in this turn (or a routine run) means mail.
  const fromMail = ctx.claims.tainted || ctx.claims.run.kind === "automation";
  const who = firstName(me.name) || "Someone";
  const label = fromMail ? `Added by Otie from ${who}'s mail or chat` : `${who} told Otie in chat`;

  if (parent && (changesTrip || !tripId)) {
    tripId = await saveTrip(tx, {
      id: tripId,
      title: args.title === undefined ? null : hideCardNumbers(args.title),
      startsOn: args.starts ?? null,
      endsOn: args.ends ?? null,
      summary: args.summary === undefined ? null : hideCardNumbers(args.summary),
      budgetMinor: args.budget ? toMinor(args.budget.amount) : null,
      currency: args.budget?.currency ?? null,
      travellers: travellers ?? (tripId ? null : [me.id]),
    });
  }
  if (!tripId) return fail("There's no such trip.");
  const changed =
    args.items && args.items.length > 0
      ? await upsertTripItems(
          tx,
          tripId,
          fromMail ? "mail" : "chat",
          label,
          args.items.map(toInput),
        )
      : 0;

  const current = await tripItems(tx, tripId);
  const byTitle = (title: string) => {
    const w = title.trim().toLowerCase();
    const exact = current.filter((i) => i.title.toLowerCase() === w);
    const found =
      exact.length > 0 ? exact : current.filter((i) => i.title.toLowerCase().includes(w));
    return found.length === 1 ? found[0] : undefined;
  };
  let removed = 0;
  if (args.remove_items?.length) {
    const ids = args.remove_items.map((t) => byTitle(t)?.id);
    const missing = args.remove_items.filter((_, i) => !ids[i]);
    if (missing.length > 0) return fail(`No item called ${missing.join(", ")} on this trip.`);
    removed = await removeTripItems(tx, tripId, ids as string[]);
  }
  const picked: string[] = [];
  for (const p of args.picks ?? []) {
    const traveller = member(family, p.traveller);
    if (!traveller) return fail(`No one in the family called ${p.traveller}.`);
    if (!parent && traveller.id !== me.id) return fail(PARENT_ONLY);
    const item = byTitle(p.item);
    if (!item) return fail(`No item called "${p.item}" on this trip. Add it first.`);
    await setTripPick(tx, tripId, item.id, traveller.id);
    picked.push(`${firstName(traveller.name)}: ${item.title}`);
  }
  const view = await tripView(tx, tripId);
  return ok({
    trip: view.title,
    ...(changed ? { items_saved: changed } : {}),
    ...(removed ? { removed } : {}),
    ...(picked.length ? { picks: picked } : {}),
    source: label,
    page: pageLink(ctx, tripId),
  });
}

export const tripSave = riftTool({
  name: "trip_save",
  description:
    "Create or update a Trip page: dates, short version, budget, who goes, bookings (flights, stay, transport) and day items, one pick each. Only what a booking mail or the family actually says; status booked only with a confirmation. Never card or passport numbers. Otie doesn't book or pay.",
  input: SaveArgs,
  policy: ownDescriptor("note.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const run = ctx.claims.run.kind;
    if (run !== "interactive" && run !== "automation")
      return fail("Trips are changed only in chat or by the Trip page routine.");
    try {
      return await withUser(ctx.db, ctx.claims.userId, (tx) => save(tx, ctx, args));
    } catch (error) {
      if (error instanceof FamilyError) return fail(PARENT_ONLY);
      if (error instanceof TripError)
        return fail(
          error.reason === "picked"
            ? "That's already someone else's pick. A parent can change it."
            : error.reason === "title_needed"
              ? "A new trip needs a title."
              : "Some of that couldn't be saved. Check the dates, times and amounts.",
        );
      throw error;
    }
  },
});
