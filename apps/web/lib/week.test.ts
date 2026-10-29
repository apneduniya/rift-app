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
import { COLOUR_NAME as WEEK_COLOUR_NAME } from "../app/p/week/_components/colour";
import { COLOUR_NAME } from "./style";
import { findCard, loadFamilyWeek, peekFamilyWeek } from "./week";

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

  it("says a just-connected calendar is being read, and keeps refreshing until it is", async () => {
    const lena = await seedUser(adminUrl, "Lena Rao");
    await withUser(db, lena, (tx) => ensureMyHousehold(tx));
    await seed(adminUrl, [
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', $3, 'lena.page@example.com', 'googlecalendar', $3, 'family_items', '{}')`,
        [uuidv7(), lena, `ca_${uuidv7()}`],
      ],
    ]);
    const before = await loadFamilyWeek(db, lena, new Date());
    expect(before).toMatchObject({ firstRead: true, refreshing: true });

    await withUser(db, lena, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "lena.page@example.com",
        from: new Date(Date.now() - 864e5),
        to: new Date(Date.now() + 8 * 864e5),
        ok: true,
        events: [],
      }),
    );
    await seed(adminUrl, [
      [
        `update app.live_pages p set refreshed_at = now(), refresh_requested_at = null
         from app.household_members m where m.user_id = $1 and p.household_id = m.household_id`,
        [lena],
      ],
    ]);
    const after = await loadFamilyWeek(db, lena, new Date());
    expect(after).toMatchObject({ firstRead: false, refreshing: false });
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
      // On his own calendar, which shares busy/free: what "Make private" would say.
      mine: true,
      familyItem: false,
      calendarSharing: "busy_free",
    });
    // Everyone else sees "Busy".
    const hers = await loadFamilyWeek(db, maya, new Date());
    expect(hers?.days.flatMap((d) => d.cards).find((c) => c.busy)).toMatchObject({
      title: "Busy",
      owner: { name: "Arjun" },
      canGive: false,
      canTake: false,
      mine: false,
      calendarSharing: null,
    });
    expect(hers?.days.flatMap((d) => d.cards).find((c) => c.title === "Teams call")).toMatchObject({
      mine: true,
      calendarSharing: "family_items",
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
    expect(later?.changes).toContainEqual({
      text: expect.stringMatching(/^Now Ethan's: “Swim pickup, Ethan”/),
      itemId: swim?.id,
    });
    // A child profile can't do a pickup: the flag opens that item.
    expect(later?.flags).toContainEqual(
      expect.objectContaining({
        text: expect.stringContaining("needs a grown-up"),
        itemId: swim?.id,
      }),
    );
    expect(later && findCard(later, swim?.id ?? "")?.flag?.kind).toBe("pickup_gap");
  });

  it("lets Home peek without recording a look: own items, gaps for parents, asks for you", async () => {
    await seed(adminUrl, [
      [
        "update app.week_views set seen_at = now() - interval '2 hours', previous_seen_at = null where user_id = $1",
        [maya],
      ],
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id, last_message_at) values ($1, 'whatsapp', '+99915550101', $2, now())",
        [uuidv7(), maya],
      ],
    ]);
    const peek = await peekFamilyWeek(db, maya, new Date());
    expect(peek?.me).toMatchObject({ name: "Maya", me: true });
    expect(peek?.days).toHaveLength(7);
    // Her own items: the Teams call (the pickup is Ethan's now). Seeded for tomorrow in UTC,
    // which is today or tomorrow in her zone depending on the hour the test runs.
    const own = [...(peek?.today ?? []), ...(peek?.tomorrow ?? [])].map((c) => c.title);
    expect(own).toEqual(["Teams call"]);
    // The pickup gap shows on Home only when it is tomorrow (it's on the same day as the call).
    expect(peek?.gaps.map((g) => g.card.title)).toEqual(
      peek?.tomorrow.length ? ["Swim pickup, Ethan"] : [],
    );
    expect(peek?.unseen).toBeGreaterThan(0);
    expect(peek?.asks).toEqual([]);
    // Nothing recorded: opening the page still compares with the look two hours ago.
    const opened = await loadFamilyWeek(db, maya, new Date());
    expect(opened?.changes.length).toBeGreaterThan(0);
    // Arjun (no family items of his own) asks to take the Teams call: it's on Maya's Home.
    const call = opened?.days.flatMap((d) => d.cards).find((c) => c.title === "Teams call");
    const arjunMember = opened?.people.find((p) => p.name === "Arjun")?.id ?? "";
    expect(
      await withUser(db, arjun, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: call?.id ?? "",
          toMemberId: arjunMember,
          outboxId: uuidv7(),
          payload: {},
        }),
      ),
    ).toBe("asked");
    const after = await peekFamilyWeek(db, maya, new Date());
    expect(after?.asks).toEqual([
      expect.objectContaining({
        itemId: call?.id,
        title: "Teams call",
        take: true,
        askerName: "Arjun",
        asker: expect.objectContaining({ name: "Arjun" }),
      }),
    ]);
    const week = await loadFamilyWeek(db, arjun, new Date());
    expect(week && findCard(week, call?.id ?? "")?.ask).toMatchObject({
      to: { name: "Arjun" },
      waitingFor: { name: "Maya" },
      mine: false,
    });
  });
});

describe("member colours", () => {
  it("are the portal's member text shades, which the calendar colours are picked from", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    for (const [name, hex] of Object.entries(MEMBER_COLOUR_HEX))
      expect(css).toContain(`--color-member-${name}-text: ${hex};`);
  });

  it("are named as the prototype names them, everywhere (D3 names, 2026-10-22)", () => {
    // One map for Settings, Family, onboarding and the Family Week drawer.
    expect(WEEK_COLOUR_NAME).toBe(COLOUR_NAME);
    const proto = readFileSync(
      new URL("../../../docs/design/otie-ui-prototype/portal-data.js", import.meta.url),
      "utf8",
    );
    const fill: Partial<Record<keyof typeof COLOUR_NAME, string>> = {
      sky: "#3a74c9",
      teal: "#2e9466",
      gold: "#c97a26",
      plum: "#a8509a",
      coral: "#E58C75",
      sage: "#A2AA8C",
    };
    for (const [enumName, hex] of Object.entries(fill))
      expect(proto).toContain(`['${hex}', '${COLOUR_NAME[enumName as keyof typeof fill]}']`);
  });
});
