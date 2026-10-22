import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  saveTrip,
  setTripPick,
  tripItems,
  upsertTripItems,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { loadTripPage } from "./trip";

/** The Trip page's data (ADR-0029): who may open it, what each person sees. Fictional people. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

let maya = "";
let aaravUser = "";
let aarav = "";
let outsider = "";
let trip = "";
const now = new Date("2026-11-20T04:00:00Z");

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya Chauhan");
  aaravUser = await seedUser(adminUrl, "Aarav Chauhan");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  aarav = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'sage')",
      [aarav, household, aaravUser],
    ],
  ]);
  outsider = await seedUser(adminUrl, "Olive Outsider");
  await withUser(db, outsider, (tx) => ensureMyHousehold(tx));
  trip = await withUser(db, maya, async (tx) => {
    const id = await saveTrip(tx, {
      id: null,
      title: "Penang",
      startsOn: "2026-12-12",
      endsOn: "2026-12-14",
      budgetMinor: 240_000,
      currency: "SGD",
      travellers: [aarav],
    });
    await upsertTripItems(tx, id, "mail", "From Maya's booking mail", [
      {
        externalId: "flight|ref|k7qx2p",
        kind: "flight",
        title: "Singapore to Penang, and back",
        day: "2026-12-12",
        atTime: "08:40",
        status: "booked",
        reference: "K7QX2P",
        priceMinor: 82_800,
        currency: "SGD",
      },
      {
        externalId: "stay|2026-12-12|hotel",
        kind: "stay",
        title: "Gurney Drive hotel",
        day: "2026-12-12",
        endDay: "2026-12-14",
        status: "planned",
        priceMinor: 68_400,
        currency: "SGD",
      },
    ]);
    await upsertTripItems(tx, id, "chat", "Maya told Otie in chat", [
      {
        externalId: "activity|2026-12-13|hill",
        kind: "activity",
        title: "Penang Hill funicular",
        day: "2026-12-13",
        atTime: "09:30",
      },
    ]);
    const hill = (await tripItems(tx, id)).find((i) => i.kind === "activity");
    await setTripPick(tx, id, hill?.id ?? null, aarav);
    return id;
  });
});

describe("Trip page data (ADR-0029)", () => {
  it("builds the page for a parent: bookings, days, budget, picks, references", async () => {
    const page = await loadTripPage(db, maya, trip, now);
    if (page.kind !== "trip") throw new Error("expected the trip");
    const v = page.view;
    expect(v).toMatchObject({ title: "Penang", dates: "Sat 12 to Mon 14 Dec", parent: true });
    expect(v.bookings.map((b) => [b.title, b.statusText, b.reference])).toEqual([
      ["Singapore to Penang, and back", "Booked", "K7QX2P"],
      ["Gurney Drive hotel", "Not booked yet", null],
    ]);
    expect(v.days.map((d) => [d.label, d.items.map((i) => i.title)])).toEqual([
      ["Sun 13 Dec", ["Penang Hill funicular"]],
    ]);
    expect(v.budget).toMatchObject({ bookedMinor: 82_800, plannedMinor: 240_000, other: 0 });
    expect(v.picks.map((p) => [p.person.name, p.item?.title])).toEqual([
      ["Aarav", "Penang Hill funicular"],
    ]);
    expect(v.allBooked).toBe(false);
    expect(v.notBooked).toBe(1);
  });

  it("shows a child the trip without references", async () => {
    const page = await loadTripPage(db, aaravUser, trip, now);
    if (page.kind !== "trip") throw new Error("expected the trip");
    expect(page.view.parent).toBe(false);
    expect(page.view.bookings.every((b) => b.reference === null)).toBe(true);
  });

  it("is private to anyone else, and for made-up or malformed ids", async () => {
    expect(await loadTripPage(db, outsider, trip, now)).toEqual({ kind: "private" });
    expect(await loadTripPage(db, maya, uuidv7(), now)).toEqual({ kind: "private" });
    expect(await loadTripPage(db, maya, "penang", now)).toEqual({ kind: "private" });
    expect(await loadTripPage(db, maya, "' or 1=1 --", now)).toEqual({ kind: "private" });
  });
});
