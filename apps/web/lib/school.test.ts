import { randomBytes } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { DevKeyProvider } from "@rift/crypto";
import {
  createDatabase,
  ensureMyHousehold,
  fileSchoolItems,
  noteSchoolMail,
  schoolMailSource,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import pg from "pg";
import {
  addFeed,
  loadSchoolPage,
  portalCheckHint,
  removeFeed,
  schoolSettings,
  schoolTile,
} from "./school";

/** The School page's data (ADR-0024): who sees which child, groups, sources. Fictional people. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const keys = new DevKeyProvider(new Uint8Array(randomBytes(32)));

let maya = "";
let aaravUser = "";
let aarav = "";
let ethan = "";
let outsider = "";
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya Chauhan");
  aaravUser = await seedUser(adminUrl, "Aarav Chauhan");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  aarav = uuidv7();
  ethan = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour, school_level) values ($1, $2, $3, 'child', 'sage', 'Sec 2')",
      [aarav, household, aaravUser],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [ethan, household],
    ],
  ]);
  outsider = await seedUser(adminUrl, "Olive Outsider");
  await withUser(db, outsider, (tx) => ensureMyHousehold(tx));
  const file = (
    child: string,
    kind: "mail" | "chat",
    label: string,
    link: string | null,
    items: Parameters<typeof fileSchoolItems>[1]["items"],
  ) =>
    withUser(db, maya, async (tx) => {
      // Mail items come only from an email the parent's run noted.
      let sourceId = uuidv7();
      if (kind === "mail") {
        const run = uuidv7();
        const messageId = uuidv7();
        await noteSchoolMail(
          tx,
          run,
          [
            {
              toolkit: "gmail",
              account: "maya@example.com",
              messageId,
              label,
              link,
              receivedAt: null,
            },
          ],
          1,
        );
        sourceId = (await schoolMailSource(tx, run, "m1"))?.id ?? sourceId;
      }
      return fileSchoolItems(tx, {
        childMemberId: child,
        sourceKind: kind,
        sourceId,
        label,
        link,
        items,
      });
    });
  await file(aarav, "mail", "Google Classroom email", "https://mail.google.com/mail/u/0/#all/1", [
    {
      externalId: "a",
      kind: "assignment",
      title: "English essay",
      dueAt: inDays(2),
      status: "due",
    },
    {
      externalId: "b",
      kind: "assignment",
      title: "Science worksheet",
      dueAt: inDays(-1),
      status: "late",
    },
    {
      externalId: "g",
      kind: "assignment",
      title: "Chinese composition",
      dueAt: inDays(-2),
      status: "done",
    },
  ]);
  await file(aarav, "chat", "Photo sent to Otie, 1 Nov", null, [
    {
      externalId: "c",
      kind: "assignment",
      title: "English essay",
      dueAt: inDays(2),
      status: "due",
    },
    { externalId: "d", kind: "form", title: "Zoo trip consent", signIn: "Parents Gateway" },
    { externalId: "e", kind: "test", title: "Maths WA2", dueAt: inDays(3) },
    { externalId: "f", kind: "grade", title: "Maths WA1", grade: "18 / 25" },
  ]);
});

describe("loadSchoolPage", () => {
  it("shows a parent the child's page, merged across sources, with the mail link", async () => {
    const page = await loadSchoolPage(db, maya, "aarav", new Date());
    if (page.kind !== "page") throw new Error("expected a page");
    const v = page.view;
    expect(v.child).toEqual({ key: "aarav", name: "Aarav", colour: "sage", schoolLevel: "Sec 2" });
    expect(v.me).toBe(false);
    expect(v.tabs.map((t) => [t.key, t.current])).toEqual([
      ["aarav", true],
      ["ethan", false],
    ]);
    expect(v.sections.dueThisWeek).toHaveLength(1);
    expect(v.sections.dueThisWeek[0]?.sources).toEqual([
      {
        label: "Google Classroom email",
        link: "https://mail.google.com/mail/u/0/#all/1",
        kind: "mail",
      },
      { label: "Photo sent to Otie, 1 Nov", link: null, kind: "chat" },
    ]);
    expect(v.sections.late.map((c) => [c.title, c.badge])).toEqual([["Science worksheet", "Late"]]);
    expect(v.sections.forms[0]?.sign).toBe("Parents Gateway · only you can sign");
    expect(v.sections.tests[0]?.title).toBe("Maths WA2");
    expect(v.sections.grades[0]?.grade).toBe("18 / 25");
    expect(v.sections.done.map((c) => [c.title, c.badge])).toEqual([
      ["Chinese composition", "Done"],
    ]);
    expect(v.refreshing).toBe(true);
    // Sources: what Otie filed from mail and chat (no calendar link or portal here).
    expect(v.sources.map((x) => [x.name, x.state])).toEqual([
      ["Google Classroom email", "ok"],
      ["Photo sent to Otie, 1 Nov", "ok"],
    ]);
    expect(v.sources[0]?.when).toMatch(/^Last item /);
    // Everything arrived in the page's first read: nothing is New.
    const all = Object.values(v.sections).flat();
    expect(all.some((c) => c.isNew)).toBe(false);
  });

  it("gives a child only their own page, without the parent's mail link", async () => {
    const own = await loadSchoolPage(db, aaravUser, "aarav", new Date());
    if (own.kind !== "page") throw new Error("expected a page");
    expect(own.view.me).toBe(true);
    expect(own.view.tabs).toEqual([]);
    expect(own.view.sections.dueThisWeek[0]?.sources[0]?.link).toBeNull();
    expect(own.view.sections.forms[0]?.sign).toBe("Parents Gateway · a parent signs");
    expect(await loadSchoolPage(db, aaravUser, "ethan", new Date())).toEqual({ kind: "private" });
    expect(await loadSchoolPage(db, aaravUser, ethan, new Date())).toEqual({ kind: "private" });
  });

  it("marks New what arrived in the last day, after the page's first read", async () => {
    await seed(adminUrl, [
      [
        "update app.school_items set first_seen_at = now() - interval '3 days' where child_member_id = $1 and title <> 'Maths WA2'",
        [aarav],
      ],
    ]);
    const page = await loadSchoolPage(db, maya, "aarav", new Date());
    if (page.kind !== "page") throw new Error("expected a page");
    const all = Object.values(page.view.sections).flat();
    expect(all.filter((c) => c.isNew).map((c) => c.title)).toEqual(["Maths WA2"]);
  });

  it("gives Home's tile its counts without asking for a refresh (2026-10-22)", async () => {
    const requested = async () => {
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      try {
        const r = await c.query(
          "select p.refresh_requested_at from app.live_pages p join app.household_members m on m.household_id = p.household_id where m.id = $1 and p.kind = 'school'",
          [aarav],
        );
        return r.rows[0]?.refresh_requested_at ?? null;
      } finally {
        await c.end();
      }
    };
    await seed(adminUrl, [
      [
        "update app.live_pages p set refresh_requested_at = null from app.household_members m where m.id = $1 and p.household_id = m.household_id and p.kind = 'school'",
        [aarav],
      ],
    ]);
    const page = await loadSchoolPage(db, maya, "aarav", new Date(), { refresh: false });
    if (page.kind !== "page") throw new Error("expected a page");
    expect(await requested()).toBeNull();
    expect(schoolTile(page.view)).toEqual({
      due: 1,
      late: 1,
      status: expect.stringMatching(/^(Not updated yet|Updated .+)$/),
    });
    // A portal waiting for a login check says so instead.
    const waiting = {
      ...page.view,
      portals: [{ label: "SLS", needsCheck: true, checkId: null, checkBy: null, lastRead: null }],
    };
    expect(schoolTile(waiting).status).toBe("SLS needs a login check");
    // Opening the page itself still asks for one.
    await loadSchoolPage(db, maya, "aarav", new Date());
    expect(await requested()).not.toBeNull();
  });

  it("is private to anyone outside the family, and for unknown keys", async () => {
    expect(await loadSchoolPage(db, outsider, "aarav", new Date())).toEqual({ kind: "private" });
    expect(await loadSchoolPage(db, outsider, aarav, new Date())).toEqual({ kind: "private" });
    expect(await loadSchoolPage(db, maya, "nobody", new Date())).toEqual({ kind: "private" });
  });
});

describe("calendar links in Family settings", () => {
  it("lets a parent add and remove a link; never shows the URL; refuses others", async () => {
    expect(await addFeed(db, maya, ethan, "http://cal.example.com/x.ics", keys)).toEqual({
      ok: false,
      reason: "bad_link",
    });
    expect(await addFeed(db, maya, ethan, "webcal://cal.example.com/e-secret.ics", null)).toEqual({
      ok: false,
      reason: "off",
    });
    expect(await addFeed(db, aaravUser, aarav, "webcal://cal.example.com/a.ics", keys)).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(await addFeed(db, maya, ethan, "webcal://cal.example.com/e-secret.ics", keys)).toEqual({
      ok: true,
      status: "added",
    });
    const settings = await schoolSettings(db, maya, new Date());
    expect(settings?.map((c) => [c.name, c.feeds.length])).toEqual([
      ["Aarav", 0],
      ["Ethan", 1],
    ]);
    expect(JSON.stringify(settings)).not.toContain("e-secret");
    expect(await schoolSettings(db, aaravUser, new Date())).toBeNull();
    const feed = settings?.[1]?.feeds[0]?.id ?? "";
    expect(await removeFeed(db, aaravUser, feed)).toBe(false);
    expect(await removeFeed(db, maya, feed)).toBe(true);
  });
});

describe("a pending login check on the School page, per viewer", () => {
  it("tells the recipient to use her link, the other parent who has it, and a child nothing", () => {
    expect(portalCheckHint({ checkId: "c1", checkBy: "Maya" }, true)).toBe(
      "Check it from the link Otie sent you.",
    );
    expect(portalCheckHint({ checkId: null, checkBy: "Maya" }, true)).toBe("Maya has the link.");
    expect(portalCheckHint({ checkId: null, checkBy: null }, true)).toBe(
      "Ask Otie in chat to read it again for a new link.",
    );
    expect(portalCheckHint({ checkId: null, checkBy: null }, false)).toBe("");
    for (const hint of [true, false].map((parent) =>
      portalCheckHint({ checkId: null, checkBy: "Maya" }, parent),
    ))
      expect(hint).not.toContain("saved the login");
  });
});
