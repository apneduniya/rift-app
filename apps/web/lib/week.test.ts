import { readFileSync } from "node:fs";
import { MEMBER_COLOUR_HEX, uuidv7 } from "@rift/core";
import {
  askWeekHandover,
  createDatabase,
  ensureMyHousehold,
  storeWeekAccount,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { loadFamilyWeek } from "./week";

/** The Family Week page's data (ADR-0022): who sees what, the strip, flags. Fictional people. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

let maya = "";
let arjun = "";
let ethan = "";
const tomorrow = (h: number, m = 0) => {
  const d = new Date(Date.now() + 864e5);
  d.setUTCHours(h, m, 0, 0);
  return d;
};

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya Chauhan");
  arjun = await seedUser(adminUrl, "Arjun Chauhan");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  ethan = uuidv7();
  await seed(adminUrl, [
    ["update app.household_members set colour = 'coral' where user_id = $1", [maya]],
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
      [uuidv7(), household, arjun],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [ethan, household],
    ],
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', 'ca_w1', 'maya.page@example.com', 'googlecalendar', 'ca_w1', 'family_items', '{}'),
              ($3, $4, 'composio', 'ca_w2', 'arjun.page@work.example.org', 'outlook', 'ca_w2', 'busy_free', '{}')`,
      [uuidv7(), maya, uuidv7(), arjun],
    ],
  ]);
  const store = (user: string, toolkit: string, account: string, events: object[]) =>
    withUser(db, user, (tx) =>
      storeWeekAccount(tx, {
        toolkit,
        account,
        from: new Date(Date.now() - 864e5),
        to: new Date(Date.now() + 8 * 864e5),
        ok: true,
        events: events as never,
      }),
    );
  await store(maya, "googlecalendar", "maya.page@example.com", [
    {
      id: "p",
      title: "Swim pickup, Ethan",
      location: null,
      startsAt: tomorrow(8),
      endsAt: tomorrow(8, 30),
      allDay: false,
    },
    {
      id: "c",
      title: "Teams call",
      location: null,
      startsAt: tomorrow(7, 30),
      endsAt: tomorrow(9),
      allDay: false,
    },
  ]);
  await store(arjun, "outlook", "arjun.page@work.example.org", [
    {
      id: "b",
      title: "Board with Acme",
      location: "HQ",
      startsAt: tomorrow(2),
      endsAt: tomorrow(3),
      allDay: false,
    },
  ]);
});

describe("Family Week page data", () => {
  it("is private to people in no family", async () => {
    const outsider = await seedUser(adminUrl, "Olu");
    expect(await loadFamilyWeek(db, outsider, new Date())).toBeNull();
  });

  it("shows owners in colour, busy blocks without titles, the pickup clash and who's free", async () => {
    const week = await loadFamilyWeek(db, arjun, new Date());
    expect(week?.people.map((p) => [p.name, p.colour, p.me])).toEqual([
      ["Maya", "coral", false],
      ["Arjun", "sky", true],
      ["Ethan", "gold", false],
    ]);
    // His own busy/free calendar: he sees the title; it can't be handed over.
    const mine = week?.days.flatMap((d) => d.cards) ?? [];
    expect(mine.find((c) => c.title === "Board with Acme")).toMatchObject({
      busy: false,
      owner: { name: "Arjun" },
      canGive: false,
      canTake: false,
    });
    // Everyone else sees "Busy".
    const hers = await loadFamilyWeek(db, maya, new Date());
    expect(hers?.days.flatMap((d) => d.cards).find((c) => c.busy)).toMatchObject({
      title: "Busy",
      owner: { name: "Arjun" },
      canGive: false,
      canTake: false,
    });
    expect(JSON.stringify(hers)).not.toMatch(/Acme|HQ/);
    expect(week?.flags).toEqual([expect.objectContaining({ kind: "pickup_gap", free: ["Arjun"] })]);
    expect(week?.refreshing).toBe(true); // never refreshed: the page asked for it
  });

  it("gives an item to a child profile and shows it in the strip", async () => {
    const first = await loadFamilyWeek(db, maya, new Date());
    const swim = first?.days.flatMap((d) => d.cards).find((c) => c.title.startsWith("Swim"));
    expect(swim).toMatchObject({ canGive: true, canTake: false });
    // Arjun (a parent) may give it on or take it himself.
    const his = (await loadFamilyWeek(db, arjun, new Date()))?.days
      .flatMap((d) => d.cards)
      .find((c) => c.id === swim?.id);
    expect(his).toMatchObject({ canGive: true, canTake: true });
    await seed(adminUrl, [
      ["update app.week_views set seen_at = now() - interval '1 hour' where user_id = $1", [arjun]],
    ]);
    // What "Give to Ethan" does for a child profile (through the toolhost): given directly.
    expect(
      await withUser(db, maya, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: swim?.id ?? "",
          toMemberId: ethan,
          outboxId: uuidv7(),
          payload: {},
        }),
      ),
    ).toBe("assigned");
    const later = await loadFamilyWeek(db, arjun, new Date());
    const moved = later?.days.flatMap((d) => d.cards).find((c) => c.id === swim?.id);
    expect(moved).toMatchObject({ owner: { name: "Ethan" }, was: { name: "Maya" } });
    expect(later?.changes).toContainEqual(
      expect.stringMatching(/^Now Ethan's: “Swim pickup, Ethan”/),
    );
    // A child profile can't do a pickup.
    expect(later?.flags.some((f) => f.text.includes("needs a grown-up"))).toBe(true);
  });
});

describe("member colours", () => {
  it("are the portal's member text shades, which the calendar colours are picked from", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    for (const [name, hex] of Object.entries(MEMBER_COLOUR_HEX))
      expect(css).toContain(`--color-member-${name}-text: ${hex};`);
  });
});
