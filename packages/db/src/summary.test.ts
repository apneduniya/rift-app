import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { ensureMyHousehold } from "./identity.js";
import { dailySummariesToSync } from "./routines-dal.js";
import { actionExecutions, householdMembers, routines } from "./schema/index.js";
import { inQuietHours, mySummarySettings, setSummarySettings } from "./summary.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";
import { accountItemCount, forgetAccountData } from "./account-data.js";

describe("removing an account (flow E7)", () => {
  it("deletes only that person's Family Week items from that account", async () => {
    const maya = await member("Maya");
    const arjun = await member("Arjun");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const item = (user: string, account: string, ext: string) =>
      [
        "insert into app.week_items (id, household_id, source_user_id, toolkit, account, external_id, title, starts_at, ends_at) values ($1, $2, $3, 'googlecalendar', $4, $5, 'Swim', now(), now() + interval '1 hour')",
        [uuidv7(), household, user, account, ext],
      ] as [string, unknown[]];
    await seed(adminUrl, [
      item(maya, "maya@bank.example.com", "e1"),
      item(maya, "maya@bank.example.com", "e2"),
      item(maya, "maya@example.com", "e3"),
      item(arjun, "maya@bank.example.com", "e4"),
    ]);
    expect(await withUser(db, maya, (tx) => accountItemCount(tx, "Maya@Bank.example.com"))).toBe(2);
    const revision = async () => {
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      const r = await c.query(
        "select coalesce(max(revision), 0)::int as n from app.live_pages where household_id = $1",
        [household],
      );
      await c.end();
      return r.rows[0]?.n as number;
    };
    const before = await revision();
    expect(await withUser(db, maya, (tx) => forgetAccountData(tx, "maya@bank.example.com"))).toBe(
      2,
    );
    // Family Week drops them at once: the page's revision moved.
    expect(await revision()).toBeGreaterThan(before);
    expect(await withUser(db, maya, (tx) => accountItemCount(tx, "maya@bank.example.com"))).toBe(0);
    expect(await withUser(db, maya, (tx) => accountItemCount(tx, "maya@example.com"))).toBe(1);
    // Someone else's item from an address that looks the same is untouched.
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const r = await admin.query(
      "select count(*)::int as n from app.week_items where source_user_id = $1",
      [arjun],
    );
    await admin.end();
    expect(r.rows[0]?.n).toBe(1);
  });
});

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

async function member(name: string): Promise<string> {
  const id = await seedUser(adminUrl, name);
  await seed(adminUrl, [["update app.users set status = 'active' where id = $1", [id]]]);
  await withUser(db, id, (tx) => ensureMyHousehold(tx));
  return id;
}

describe("quiet hours", () => {
  it("covers the start, not the end, and wraps past midnight", () => {
    expect(inQuietHours("22:00", "22:00", "07:00")).toBe(true);
    expect(inQuietHours("03:30", "22:00", "07:00")).toBe(true);
    expect(inQuietHours("07:00", "22:00", "07:00")).toBe(false);
    expect(inQuietHours("18:00", "22:00", "07:00")).toBe(false);
    expect(inQuietHours("13:00", "12:00", "14:00")).toBe(true);
    expect(inQuietHours("18:00", null, null)).toBe(false);
  });
});

describe("summary settings", () => {
  it("default to on at 6pm, full, no quiet hours; each person changes only their own", async () => {
    const maya = await member("Maya");
    const arjun = await member("Arjun");
    expect(await withUser(db, maya, (tx) => mySummarySettings(tx, maya))).toEqual({
      dailySummary: true,
      summaryAt: "18:00",
      summaryLevel: "full",
      quietStart: null,
      quietEnd: null,
      emailBackup: false,
    });
    expect(
      await withUser(db, maya, (tx) =>
        setSummarySettings(tx, maya, {
          summaryAt: "19:30",
          summaryLevel: "less",
          quietStart: "22:00",
          quietEnd: "07:00",
          emailBackup: true,
        }),
      ),
    ).toBe(true);
    expect((await withUser(db, maya, (tx) => mySummarySettings(tx, maya)))?.summaryAt).toBe(
      "19:30",
    );
    // Arjun can't change Maya's row (RLS: own row only), even naming her id.
    expect(
      await withUser(db, arjun, (tx) => setSummarySettings(tx, maya, { dailySummary: false })),
    ).toBe(false);
    expect((await withUser(db, maya, (tx) => mySummarySettings(tx, maya)))?.dailySummary).toBe(
      true,
    );
  });

  it("default to off for children and child profiles, who can turn it on", async () => {
    const maya = await member("Maya");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const ava = await seedUser(adminUrl, "Ava");
    await seed(adminUrl, [["update app.users set status = 'active' where id = $1", [ava]]]);
    const profile = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'child')",
        [uuidv7(), household, ava],
      ],
      [
        "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Ethan')",
        [profile, household],
      ],
    ]);
    expect((await withUser(db, maya, (tx) => mySummarySettings(tx, maya)))?.dailySummary).toBe(
      true,
    );
    expect((await withUser(db, ava, (tx) => mySummarySettings(tx, ava)))?.dailySummary).toBe(false);
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const summaryOf = async (id: string) =>
      (await admin.query("select daily_summary from app.household_members where id = $1", [id]))
        .rows[0]?.daily_summary;
    expect(await summaryOf(profile)).toBe(false);
    // A profile claimed by its child keeps its setting; a child who turns it on keeps it on.
    const ethan = await seedUser(adminUrl, "Ethan");
    await admin.query(
      "update app.household_members set user_id = $2, role = 'child', display_name = null where id = $1",
      [profile, ethan],
    );
    expect(await summaryOf(profile)).toBe(false);
    await admin.end();
    expect(
      await withUser(db, ava, (tx) => setSummarySettings(tx, ava, { dailySummary: true })),
    ).toBe(true);
    expect((await withUser(db, ava, (tx) => mySummarySettings(tx, ava)))?.dailySummary).toBe(true);
    // A child's summary that was running before is listed for the worker to pause once it's off.
    await withUser(db, ava, (tx) => setSummarySettings(tx, ava, { dailySummary: false }));
    await withUser(db, ava, (tx) =>
      tx.insert(routines).values({
        id: uuidv7(),
        userId: ava,
        templateSlug: "daily-summary",
        templateVersion: 1,
        name: "Daily summary",
        scheduleRrule: "FREQ=DAILY",
        scheduleAt: "18:00",
        timeZone: "Asia/Singapore",
        nextRunAt: new Date(Date.now() + 3_600_000),
        manifest: {},
        status: "active",
      }),
    );
    expect(await withSystem(db, (tx) => dailySummariesToSync(tx, 1000))).toContain(ava);
  });

  it("refuses a bad time and half-set quiet hours", async () => {
    const maya = await member("Maya");
    expect(
      await pgErrorOf(
        withUser(db, maya, (tx) => setSummarySettings(tx, maya, { summaryAt: "25:00" })),
      ),
    ).toMatch(/check constraint/);
    expect(
      await pgErrorOf(
        withUser(db, maya, (tx) => setSummarySettings(tx, maya, { quietStart: "22:00" })),
      ),
    ).toMatch(/check constraint/);
  });

  it("still can't change role or family through the column grants", async () => {
    const maya = await member("Maya");
    expect(
      await pgErrorOf(
        withUser(db, maya, (tx) =>
          tx
            .update(householdMembers)
            .set({ role: "co_admin" })
            .where(eq(householdMembers.userId, maya)),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});

describe("daily summary sync list", () => {
  it("lists active people whose summary routine is missing or out of step", async () => {
    const maya = await member("Maya");
    const listed = async () => withSystem(db, (tx) => dailySummariesToSync(tx, 1000));
    expect(await listed()).toContain(maya);
    const id = uuidv7();
    await withUser(db, maya, (tx) =>
      tx.insert(routines).values({
        id,
        userId: maya,
        templateSlug: "daily-summary",
        templateVersion: 1,
        name: "Daily summary",
        scheduleRrule: "FREQ=DAILY",
        scheduleAt: "18:00",
        timeZone: "Asia/Singapore",
        nextRunAt: new Date(Date.now() + 3_600_000),
        manifest: {},
        status: "active",
      }),
    );
    expect(await listed()).not.toContain(maya);
    await withUser(db, maya, (tx) => setSummarySettings(tx, maya, { dailySummary: false }));
    expect(await listed()).toContain(maya);
    await withUser(db, maya, (tx) =>
      tx.update(routines).set({ status: "paused", nextRunAt: null }).where(eq(routines.id, id)),
    );
    expect(await listed()).not.toContain(maya);
    await seed(adminUrl, [
      ["update app.users set time_zone = 'Europe/London' where id = $1", [maya]],
    ]);
    expect(await listed()).toContain(maya);
  });

  it("skips people still signing up", async () => {
    const lee = await seedUser(adminUrl, "Lee");
    await withUser(db, lee, (tx) => ensureMyHousehold(tx));
    expect(await withSystem(db, (tx) => dailySummariesToSync(tx, 1000))).not.toContain(lee);
  });
});

describe("recorded actions", () => {
  it("allow automatic own writes, and only undone_at changes after the fact", async () => {
    const maya = await member("Maya");
    const id = uuidv7();
    await withUser(db, maya, (tx) =>
      tx.insert(actionExecutions).values({
        id,
        userId: maya,
        idempotencyKey: `auto:${id}`,
        auto: true,
        capability: "calendar.write_own",
        tool: "calendar_add_event",
        actionHash: "h",
        status: "succeeded",
        summary: "Added “Swim” to maya@example.com",
        undo: { tool: "calendar_delete_event", input: { event_id: "e1" } },
      }),
    );
    // Neither an approval, a grant nor automatic: refused.
    expect(
      await pgErrorOf(
        withUser(db, maya, (tx) =>
          tx.insert(actionExecutions).values({
            id: uuidv7(),
            userId: maya,
            idempotencyKey: `x:${id}`,
            capability: "calendar.write_own",
            tool: "calendar_add_event",
            actionHash: "h",
          }),
        ),
      ),
    ).toMatch(/check constraint/);
    await withUser(db, maya, (tx) =>
      tx.update(actionExecutions).set({ undoneAt: new Date() }).where(eq(actionExecutions.id, id)),
    );
    expect(
      await pgErrorOf(
        withUser(db, maya, (tx) =>
          tx.update(actionExecutions).set({ summary: "x" }).where(eq(actionExecutions.id, id)),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});
