import { uuidv7 } from "@rift/core";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { type Tx, withUser } from "./dal.js";
import { FamilyError, removeHouseholdMember } from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";
import {
  deleteTrip,
  forgetTripMail,
  removeTripItems,
  saveTrip,
  setTripPick,
  TripError,
  type TripItemInput,
  tripItems,
  tripList,
  tripMailItemCount,
  tripTravellers,
  tripView,
  upsertTripItems,
} from "./trip.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

/** Maya (admin), Arjun (co-admin), Aarav (child with a phone), Ethan (a profile). Fictional. */
async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const arjun = await seedUser(adminUrl, "Arjun");
  const aaravUser = await seedUser(adminUrl, "Aarav");
  const arjunMember = uuidv7();
  const aarav = uuidv7();
  const ethan = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
      [arjunMember, household, arjun],
    ],
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'sage')",
      [aarav, household, aaravUser],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [ethan, household],
    ],
  ]);
  const mayaMember = await withUser(db, maya, async (tx) => (await tripsMe(tx)) as string);
  return { household, maya, arjun, aaravUser, aarav, ethan, arjunMember, mayaMember };
}

async function tripsMe(tx: Tx) {
  const r = await tx.execute(
    "select m.id from app.household_members m where m.user_id = app_private.current_user_id()",
  );
  return r.rows[0]?.["id"];
}

const flight: TripItemInput = {
  externalId: "flight|K7QX2P",
  kind: "flight",
  title: "Singapore to Penang, and back",
  detail: "Sat 8:40am out, Mon 7:10pm back, 4 seats",
  day: "2026-12-12",
  atTime: "08:40",
  status: "booked",
  reference: "K7QX2P",
  priceMinor: 82_800,
  currency: "SGD",
};
const hill: TripItemInput = {
  externalId: "activity|2026-12-13|penang hill",
  kind: "activity",
  title: "Penang Hill funicular",
  day: "2026-12-13",
  atTime: "09:30",
  status: "planned",
};

const notAllowed = (run: Promise<unknown>) =>
  expect(run).rejects.toEqual(new FamilyError("not_allowed"));

async function penang(f: Awaited<ReturnType<typeof family>>) {
  return withUser(db, f.maya, async (tx) => {
    const id = await saveTrip(tx, {
      id: null,
      title: "Penang",
      startsOn: "2026-12-12",
      endsOn: "2026-12-14",
      summary: "Two nights by Gurney Drive.",
      budgetMinor: 240_000,
      currency: "SGD",
      travellers: [f.mayaMember, f.arjunMember, f.aarav, f.ethan],
    });
    await upsertTripItems(tx, id, "mail", "Added by Otie from Maya's mail or chat", [flight]);
    await upsertTripItems(tx, id, "chat", "Maya told Otie in chat", [hill]);
    return id;
  });
}

describe("Trip page (ADR-0029)", () => {
  it("keeps the tables and helpers out of the app role's reach", async () => {
    const f = await family();
    for (const table of ["trips", "trip_travellers", "trip_items"])
      expect(
        await pgErrorOf(withUser(db, f.maya, (tx) => tx.execute(`select * from app.${table}`))),
      ).toMatch(/permission denied/);
    for (const fn of ["trip_get(gen_random_uuid())", "trip_bump(gen_random_uuid(), null)"])
      expect(
        await pgErrorOf(withUser(db, f.maya, (tx) => tx.execute(`select app_private.${fn}`))),
      ).toMatch(/permission denied/);
  });

  it("shows a trip to everyone in its family and to nobody else", async () => {
    const f = await family();
    const id = await penang(f);
    for (const user of [f.maya, f.arjun, f.aaravUser]) {
      const view = await withUser(db, user, (tx) => tripView(tx, id));
      expect(view.title).toBe("Penang");
      expect(view.startsOn).toBe("2026-12-12");
      expect(view.budgetMinor).toBe(240_000);
      expect(view.revision).toBeGreaterThan(0);
      const list = await withUser(db, user, (tx) => tripList(tx));
      expect(list.map((t) => t.id)).toContain(id);
    }
    expect(await withUser(db, f.aaravUser, (tx) => tripView(tx, id))).toMatchObject({
      parent: false,
      me: f.aarav,
    });
    const travellers = await withUser(db, f.aaravUser, (tx) => tripTravellers(tx, id));
    expect(travellers.map((t) => t.memberId).toSorted()).toEqual(
      [f.mayaMember, f.arjunMember, f.aarav, f.ethan].toSorted(),
    );
    expect(travellers.find((t) => t.me)?.memberId).toBe(f.aarav);

    // Another family, and a made-up id: the same error.
    const other = await family();
    await notAllowed(withUser(db, other.maya, (tx) => tripView(tx, id)));
    await notAllowed(withUser(db, other.maya, (tx) => tripItems(tx, id)));
    await notAllowed(withUser(db, other.maya, (tx) => tripTravellers(tx, id)));
    await notAllowed(withUser(db, f.maya, (tx) => tripView(tx, uuidv7())));
    expect((await withUser(db, other.maya, (tx) => tripList(tx))).map((t) => t.id)).not.toContain(
      id,
    );
    // Someone in no family.
    const nobody = await seedUser(adminUrl, "Nobody");
    await notAllowed(withUser(db, nobody, (tx) => tripView(tx, id)));
  });

  it("shows a booking reference only to parents and the person it came from", async () => {
    const f = await family();
    const id = await penang(f);
    const ref = async (user: string) =>
      (await withUser(db, user, (tx) => tripItems(tx, id))).find((i) => i.kind === "flight")
        ?.reference;
    expect(await ref(f.maya)).toBe("K7QX2P");
    expect(await ref(f.arjun)).toBe("K7QX2P");
    expect(await ref(f.aaravUser)).toBeNull();
    const items = await withUser(db, f.aaravUser, (tx) => tripItems(tx, id));
    expect(items.map((i) => i.title)).toEqual([flight.title, hill.title]);
    expect(items[0]).toMatchObject({
      source: "mail",
      sourceLabel: "Added by Otie from Maya's mail or chat",
      priceMinor: 82_800,
      mine: false,
    });
  });

  it("lets only parents change a trip", async () => {
    const f = await family();
    const id = await penang(f);
    await notAllowed(
      withUser(db, f.aaravUser, (tx) => saveTrip(tx, { id: null, title: "Secret trip" })),
    );
    await notAllowed(withUser(db, f.aaravUser, (tx) => saveTrip(tx, { id, title: "Mine now" })));
    await notAllowed(
      withUser(db, f.aaravUser, (tx) => upsertTripItems(tx, id, "chat", "x", [hill])),
    );
    await notAllowed(withUser(db, f.aaravUser, (tx) => removeTripItems(tx, id, [uuidv7()])));
    await notAllowed(withUser(db, f.aaravUser, (tx) => deleteTrip(tx, id)));
    // The co-admin can; a traveller from another family can't be added.
    await withUser(db, f.arjun, (tx) => saveTrip(tx, { id, summary: "Three nights now." }));
    const other = await family();
    await notAllowed(
      withUser(db, f.maya, (tx) => saveTrip(tx, { id, travellers: [other.mayaMember] })),
    );
    await expect(withUser(db, f.maya, (tx) => saveTrip(tx, { id: null }))).rejects.toEqual(
      new TripError("title_needed"),
    );
    const view = await withUser(db, f.maya, (tx) => tripView(tx, id));
    expect(view).toMatchObject({ title: "Penang", summary: "Three nights now.", parent: true });
  });

  it("upserts by key, keeps what a later read leaves out, and stays mail once mail touched it", async () => {
    const f = await family();
    const id = await penang(f);
    const before = await withUser(db, f.maya, (tx) => tripView(tx, id));
    // The same booking again from chat, with less detail: one row, fields kept, still mail.
    const n = await withUser(db, f.maya, (tx) =>
      upsertTripItems(tx, id, "chat", "Maya told Otie in chat", [
        { externalId: flight.externalId, kind: "flight", title: flight.title, priceMinor: 83_000 },
      ]),
    );
    expect(n).toBe(1);
    const items = await withUser(db, f.maya, (tx) => tripItems(tx, id));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      reference: "K7QX2P",
      atTime: "08:40",
      priceMinor: 83_000,
      source: "mail",
      sourceLabel: "Added by Otie from Maya's mail or chat",
    });
    // A chat item read again from mail becomes mail.
    await withUser(db, f.arjun, (tx) =>
      upsertTripItems(tx, id, "mail", "Added by Otie from Arjun's mail or chat", [hill]),
    );
    const again = await withUser(db, f.maya, (tx) => tripItems(tx, id));
    expect(again[1]).toMatchObject({
      source: "mail",
      sourceLabel: "Added by Otie from Arjun's mail or chat",
    });
    expect((await withUser(db, f.maya, (tx) => tripView(tx, id))).revision).toBeGreaterThan(
      before.revision,
    );
    // Bad values are skipped, not stored.
    const bad = await withUser(db, f.maya, (tx) =>
      upsertTripItems(tx, id, "chat", "Maya told Otie in chat", [
        { externalId: "x1", kind: "activity", title: "Bad time", atTime: "25:00" },
        { externalId: "x2", kind: "activity", title: "Bad money", currency: "dollars" },
      ]),
    );
    expect(bad).toBe(0);
  });

  it("gives each traveller one pick; a child sets only their own", async () => {
    const f = await family();
    const id = await penang(f);
    const [flightRow, hillRow] = await withUser(db, f.maya, (tx) => tripItems(tx, id));
    await withUser(db, f.aaravUser, (tx) => setTripPick(tx, id, hillRow!.id, f.aarav));
    // Picking again moves the pick: still one.
    await withUser(db, f.aaravUser, (tx) => setTripPick(tx, id, flightRow!.id, f.aarav));
    let items = await withUser(db, f.maya, (tx) => tripItems(tx, id));
    expect(items.filter((i) => i.pickMemberId === f.aarav).map((i) => i.id)).toEqual([
      flightRow!.id,
    ]);
    // A child can't pick for someone else, nor take a parent's pick.
    await notAllowed(withUser(db, f.aaravUser, (tx) => setTripPick(tx, id, hillRow!.id, f.ethan)));
    await withUser(db, f.maya, (tx) => setTripPick(tx, id, hillRow!.id, f.ethan));
    await expect(
      withUser(db, f.aaravUser, (tx) => setTripPick(tx, id, hillRow!.id, f.aarav)),
    ).rejects.toEqual(new TripError("picked"));
    // Only travellers pick.
    await withUser(db, f.maya, (tx) =>
      saveTrip(tx, { id, travellers: [f.mayaMember, f.arjunMember, f.ethan] }),
    );
    await notAllowed(withUser(db, f.aaravUser, (tx) => setTripPick(tx, id, null, f.aarav)));
    items = await withUser(db, f.maya, (tx) => tripItems(tx, id));
    expect(items.find((i) => i.id === hillRow!.id)?.pickMemberId).toBe(f.ethan);
  });

  it("removes items and trips, and drops trips long over", async () => {
    const f = await family();
    const id = await penang(f);
    const [flightRow] = await withUser(db, f.maya, (tx) => tripItems(tx, id));
    expect(await withUser(db, f.maya, (tx) => removeTripItems(tx, id, [flightRow!.id]))).toBe(1);
    expect((await withUser(db, f.maya, (tx) => tripItems(tx, id))).map((i) => i.title)).toEqual([
      hill.title,
    ]);
    await withUser(db, f.maya, (tx) => deleteTrip(tx, id));
    await notAllowed(withUser(db, f.maya, (tx) => tripView(tx, id)));

    const old = await withUser(db, f.maya, (tx) =>
      saveTrip(tx, { id: null, title: "Old trip", startsOn: "2020-01-01", endsOn: "2020-01-03" }),
    );
    await withUser(db, f.maya, (tx) => saveTrip(tx, { id: null, title: "Next trip" }));
    const list = await withUser(db, f.maya, (tx) => tripList(tx));
    expect(list.map((t) => t.id)).not.toContain(old);
    expect(list.map((t) => t.title)).toContain("Next trip");
  });

  it("deletes a person's mail items when they remove a mailbox or leave (Adarsh, 2026-10-22)", async () => {
    const f = await family();
    const id = await penang(f);
    const stay: TripItemInput = {
      externalId: "stay|ref|gd1",
      kind: "stay",
      title: "Gurney Drive hotel",
      status: "booked",
      reference: "GD1",
    };
    const fileArjunsStay = () =>
      withUser(db, f.arjun, (tx) =>
        upsertTripItems(tx, id, "mail", "Added by Otie from Arjun's mail or chat", [stay]),
      );
    await fileArjunsStay();
    const titles = async () =>
      (await withUser(db, f.maya, (tx) => tripItems(tx, id))).map((i) => i.title).toSorted();
    expect(await titles()).toEqual([flight.title, stay.title, hill.title].toSorted());
    // Arjun removes a mailbox: his one item from mail goes, Maya's mail and chat items stay.
    expect(await withUser(db, f.arjun, (tx) => tripMailItemCount(tx))).toBe(1);
    const before = (await withUser(db, f.maya, (tx) => tripView(tx, id))).revision;
    expect(await withUser(db, f.arjun, (tx) => forgetTripMail(tx))).toBe(1);
    expect(await withUser(db, f.arjun, (tx) => tripMailItemCount(tx))).toBe(0);
    expect(await titles()).toEqual([flight.title, hill.title].toSorted());
    expect((await withUser(db, f.maya, (tx) => tripView(tx, id))).revision).toBeGreaterThan(before);
    // Filed again, then he is removed from the family: it goes with him.
    await fileArjunsStay();
    await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, f.arjunMember));
    expect(await titles()).toEqual([flight.title, hill.title].toSorted());
    // Maya's own count is her mail item only.
    expect(await withUser(db, f.maya, (tx) => tripMailItemCount(tx))).toBe(1);
  });
});
