import {
  createDatabase,
  dailySummariesToSync,
  ensureMyHousehold,
  schema,
  setSummarySettings,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { localHhMm } from "./local-time.js";
import { gate } from "./routines.js";
import { syncDailySummary } from "./summaries.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

async function member(name: string, timeZone: string): Promise<string> {
  const id = await seedUser(adminUrl, name, timeZone);
  await seed(adminUrl, [["update app.users set status = 'active' where id = $1", [id]]]);
  await withUser(db, id, (tx) => ensureMyHousehold(tx));
  return id;
}

const routine = async (userId: string) =>
  (
    await withUser(db, userId, (tx) =>
      tx.select().from(schema.routines).where(eq(schema.routines.templateSlug, "daily-summary")),
    )
  )[0];

describe("daily summary routine", () => {
  it("is created on by default at 6pm in the person's own time zone, across DST", async () => {
    const maya = await member("Maya", "Europe/London");
    // Saturday 24 Oct 2026, noon UTC: still British Summer Time (UTC+1).
    await syncDailySummary(db, maya, new Date("2026-10-24T12:00:00Z"));
    expect(await routine(maya)).toMatchObject({
      status: "active",
      scheduleRrule: "FREQ=DAILY",
      scheduleAt: "18:00",
      timeZone: "Europe/London",
      nextRunAt: new Date("2026-10-24T17:00:00Z"),
      mode: "just_tell_me",
    });
    // Nothing to do now: it's in step.
    expect(await withSystem(db, (tx) => dailySummariesToSync(tx, 1000))).not.toContain(maya);

    // Clocks go back on Sunday 25 Oct: 6pm is now 18:00 UTC.
    await withUser(db, maya, (tx) => setSummarySettings(tx, maya, { summaryAt: "18:00" }));
    await withUser(db, maya, (tx) =>
      tx.update(schema.routines).set({ nextRunAt: null }).where(eq(schema.routines.userId, maya)),
    );
    await syncDailySummary(db, maya, new Date("2026-10-25T12:00:00Z"));
    expect((await routine(maya))?.nextRunAt).toEqual(new Date("2026-10-25T18:00:00Z"));
  });

  it("follows the settings: a new time, off, on again, and a move to another time zone", async () => {
    const arjun = await member("Arjun", "Asia/Singapore");
    const now = new Date("2026-10-20T02:00:00Z"); // 10am in Singapore
    await syncDailySummary(db, arjun, now);
    expect((await routine(arjun))?.nextRunAt).toEqual(new Date("2026-10-20T10:00:00Z"));

    await withUser(db, arjun, (tx) => setSummarySettings(tx, arjun, { summaryAt: "19:30" }));
    await syncDailySummary(db, arjun, now);
    expect((await routine(arjun))?.nextRunAt).toEqual(new Date("2026-10-20T11:30:00Z"));

    await withUser(db, arjun, (tx) => setSummarySettings(tx, arjun, { dailySummary: false }));
    await syncDailySummary(db, arjun, now);
    expect(await routine(arjun)).toMatchObject({ status: "paused", nextRunAt: null });

    await withUser(db, arjun, (tx) => setSummarySettings(tx, arjun, { dailySummary: true }));
    await seed(adminUrl, [
      ["update app.users set time_zone = 'Asia/Kolkata' where id = $1", [arjun]],
    ]);
    expect(await withSystem(db, (tx) => dailySummariesToSync(tx, 1000))).toContain(arjun);
    await syncDailySummary(db, arjun, now);
    expect(await routine(arjun)).toMatchObject({
      status: "active",
      timeZone: "Asia/Kolkata",
      nextRunAt: new Date("2026-10-20T14:00:00Z"), // 19:30 IST
    });
    // Still one routine.
    const all = await withUser(db, arjun, (tx) => tx.select().from(schema.routines));
    expect(all).toHaveLength(1);
  });

  it("stays silent on a quiet day or when blocked, unlike other routines", () => {
    const summary = { quietIfEmpty: true, maxLines: 12, managed: true };
    const brief = { quietIfEmpty: false, maxLines: 14, managed: false };
    const blocked = { outcome: "blocked", result: null, reason: "Calendar isn't connected." };
    const empty = { outcome: "nothing_to_report", result: null, reason: null };
    expect(gate(blocked, summary)).toEqual({ text: null, decision: "suppressed_blocked" });
    expect(gate(empty, summary)).toEqual({ text: null, decision: "suppressed_empty" });
    expect(gate(blocked, brief)).toEqual({ text: "Calendar isn't connected.", decision: "sent" });
    expect(gate(empty, brief).text).toMatch(/Nothing on today/);
  });

  it("reads local wall-clock time for quiet hours", () => {
    expect(localHhMm(new Date("2026-10-20T10:00:00Z"), "Asia/Singapore")).toBe("18:00");
    expect(localHhMm(new Date("2026-10-20T16:05:00Z"), "Asia/Singapore")).toBe("00:05");
  });
});
