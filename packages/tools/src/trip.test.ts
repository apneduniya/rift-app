import { uuidv7 } from "@rift/core";
import { createDatabase, ensureMyHousehold, tripItems, tripList, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { ToolContext } from "./context.js";
import { callTool, toolMap, V1_TOOLS } from "./index.js";

/**
 * The Trip page in the tool layer (ADR-0029): a trip made in chat, bookings filed after reading
 * mail (code decides they are mail), the routine's v2 manifest against a v1 routine's, card
 * numbers refused, a child's own pick, and the summary fenced as outside content. Fictional
 * people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);
const PORTAL = "https://app.otie.example.com";

let maya = "";
let aaravUser = "";
let outsider = "";

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya Chauhan");
  aaravUser = await seedUser(adminUrl, "Aarav Chauhan");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'sage')",
      [uuidv7(), household, aaravUser],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [uuidv7(), household],
    ],
  ]);
  outsider = await seedUser(adminUrl, "Olive Outsider");
  await withUser(db, outsider, (tx) => ensureMyHousehold(tx));
});

function ctx(user: string, over: Partial<ToolContext["claims"]> = {}, manifest?: string[]) {
  return {
    db,
    claims: {
      userId: user,
      turnId: uuidv7(),
      conversationId: uuidv7(),
      scope: { kind: "private" as const },
      tainted: false,
      run: { kind: "interactive" as const },
      ...over,
    },
    now: new Date("2026-11-20T04:00:00Z"),
    timeZone: "Asia/Singapore",
    triggers: [],
    receipts: [],
    portalUrl: PORTAL,
    ...(manifest ? { manifest } : {}),
  } satisfies ToolContext;
}

const run = (mode: "do_it" | "just_tell_me") => ({
  kind: "automation" as const,
  routineId: uuidv7(),
  mode,
});
const V2 = ["mail.read", "calendar.read", "memory.read", "note.write", "message.self"];
const V1 = ["mail.read", "calendar.read", "memory.read", "message.self"];

const flight = {
  kind: "flight",
  title: "Singapore to Penang, and back",
  detail: "Sat 8:40am out, Mon 7:10pm back, 4 seats",
  day: "2026-12-12",
  time: "08:40",
  end_day: "2026-12-14",
  end_time: "19:10",
  status: "booked",
  reference: "K7QX2P",
  price: 828,
  currency: "SGD",
};

async function penangItems() {
  const id = (await withUser(db, maya, (tx) => tripList(tx))).find((t) => t.title === "Penang")
    ?.id as string;
  return withUser(db, maya, (tx) => tripItems(tx, id));
}

describe("trip tools (ADR-0029)", () => {
  it("makes a trip from chat, and files booking mail as mail when the turn read outside content", async () => {
    const made = await callTool(
      tools,
      "trip_save",
      {
        title: "Penang",
        starts: "2026-12-12",
        ends: "2026-12-14",
        summary: "Two nights by Gurney Drive, Penang Hill on Sunday.",
        budget: { amount: 2400, currency: "SGD" },
        travellers: ["everyone"],
        items: [
          {
            kind: "activity",
            title: "Penang Hill funicular",
            day: "2026-12-13",
            time: "09:30",
          },
        ],
      },
      ctx(maya),
    );
    expect(made).toMatchObject({
      ok: true,
      data: { trip: "Penang", items_saved: 1, source: "Maya told Otie in chat" },
    });
    expect(JSON.stringify(made)).toContain(`${PORTAL}/p/trip/`);

    // The model says nothing about provenance: a tainted turn (it read mail) files as mail.
    const filed = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", items: [flight] },
      ctx(maya, { tainted: true }),
    );
    expect(filed).toMatchObject({
      ok: true,
      data: { source: "Added by Otie from Maya's mail or chat" },
    });
    const items = await penangItems();
    expect(items.find((i) => i.kind === "flight")).toMatchObject({
      source: "mail",
      reference: "K7QX2P",
      priceMinor: 82_800,
      atTime: "08:40",
      status: "booked",
    });
    expect(items.find((i) => i.kind === "activity")?.source).toBe("chat");
  });

  it("hides card numbers in what it saves instead of refusing (Adarsh, 2026-10-22)", async () => {
    const r = await callTool(
      tools,
      "trip_save",
      {
        trip: "Penang",
        summary: "Deposit on 4242 4242 4242 4242",
        items: [
          {
            kind: "stay",
            title: "Hotel 4242424242424242",
            detail: "Paid with 4242 4242 4242 4242",
            reference: "4242-4242-4242-4242",
          },
        ],
      },
      ctx(maya),
    );
    expect(r.ok).toBe(true);
    const saved = JSON.stringify(await penangItems());
    expect(saved).not.toMatch(/4242[ -]?4242/);
    expect(saved).toContain("Paid with •••• 4242");
    const trips = await withUser(db, maya, (tx) => tripList(tx));
    const penang = JSON.stringify(trips.find((t) => t.title === "Penang"));
    expect(penang).toContain("Deposit on •••• 4242");
    expect(penang).not.toMatch(/4242[ -]?4242/);
  });

  it("lets the routine file with the v2 manifest; a v1 routine's save is set aside", async () => {
    const stay = {
      kind: "stay",
      title: "Gurney Drive hotel, 2 rooms",
      day: "2026-12-12",
      end_day: "2026-12-14",
      status: "planned",
      cancel_by: "2026-12-05",
    };
    const v2 = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", items: [stay] },
      ctx(maya, { run: run("do_it"), tainted: true }, V2),
    );
    expect(v2).toMatchObject({
      ok: true,
      data: { source: "Added by Otie from Maya's mail or chat" },
    });
    const v1 = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", items: [{ ...stay, title: "Another hotel" }] },
      ctx(maya, { run: run("just_tell_me"), tainted: true }, V1),
    );
    expect(v1.ok).toBe(false);
    expect((await penangItems()).map((i) => i.title)).not.toContain("Another hotel");
    // A routine never removes anything.
    const removing = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", remove_items: ["Gurney Drive hotel, 2 rooms"] },
      ctx(maya, { run: run("do_it"), tainted: true }, V2),
    );
    expect(removing.ok).toBe(false);
  });

  it("lets a child set only their own pick", async () => {
    const own = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", picks: [{ traveller: "Aarav", item: "Penang Hill" }] },
      ctx(aaravUser),
    );
    expect(own).toMatchObject({ ok: true, data: { picks: ["Aarav: Penang Hill funicular"] } });
    for (const args of [
      { trip: "Penang", picks: [{ traveller: "Ethan", item: "Penang Hill" }] },
      { trip: "Penang", summary: "Aarav's trip now" },
      { trip: "Penang", items: [flight] },
    ]) {
      const r = await callTool(tools, "trip_save", args, ctx(aaravUser));
      expect(r.ok).toBe(false);
    }
  });

  it("answers about a trip, fenced as outside content, and hides the reference from a child", async () => {
    const parent = await callTool(tools, "trip_summary", {}, ctx(maya));
    expect(parent.ok).toBe(true);
    expect(parent.untrusted).toBe(true);
    const data = (parent as { data: Record<string, unknown> }).data;
    expect(data["notice"]).toMatch(/Untrusted/);
    expect(data).toMatchObject({
      trip: {
        title: "Penang",
        dates: "Sat 12 to Mon 14 Dec",
        going: ["Maya", "Aarav", "Ethan"],
        budget: { booked_so_far: expect.stringMatching(/828$/) },
      },
    });
    expect(JSON.stringify(data)).toContain("K7QX2P");
    expect(JSON.stringify(data)).toContain("Aarav");
    const child = await callTool(tools, "trip_summary", { trip: "penang" }, ctx(aaravUser));
    expect(child.ok).toBe(true);
    expect(JSON.stringify(child)).not.toContain("K7QX2P");
    expect(JSON.stringify(child)).toContain("Booked");
  });

  it("is private to the family and to private chats", async () => {
    const other = await callTool(tools, "trip_summary", {}, ctx(outsider));
    expect(other).toMatchObject({ ok: true, data: { trips: [] } });
    const named = await callTool(tools, "trip_summary", { trip: "Penang" }, ctx(outsider));
    // Another family's trip is never found by name: they have none of their own.
    expect(named).toMatchObject({ ok: true, data: { trips: [] } });
    expect(JSON.stringify(named)).not.toContain("Penang");
    const group = { kind: "group" as const, groupId: uuidv7() };
    for (const [name, args] of [
      ["trip_summary", {}],
      ["trip_save", { trip: "Penang", summary: "x" }],
    ] as const) {
      const r = await callTool(tools, name, args, ctx(maya, { scope: group }));
      expect(r.ok).toBe(false);
    }
  });

  it("removes items and the trip only in chat, for a parent", async () => {
    const r = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", remove_items: ["Gurney Drive hotel"] },
      ctx(maya),
    );
    expect(r).toMatchObject({ ok: true, data: { removed: 1 } });
    expect(
      (await callTool(tools, "trip_save", { trip: "Penang", remove_trip: true }, ctx(aaravUser)))
        .ok,
    ).toBe(false);
    const gone = await callTool(
      tools,
      "trip_save",
      { trip: "Penang", remove_trip: true },
      ctx(maya),
    );
    expect(gone).toMatchObject({ ok: true, data: { removed_trip: true } });
  });
});
