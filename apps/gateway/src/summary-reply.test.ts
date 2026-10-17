import { uuidv7 } from "@rift/core";
import { createDatabase, ensureMyHousehold, mySummarySettings, schema, withUser } from "@rift/db";
import { seedUser } from "@rift/db/testing";
import { afterAll, describe, expect, inject, it } from "vitest";
import { answerSummaryShortcut, summaryShortcut } from "./summary-reply.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const SETTINGS = "https://otie.example.com/settings";

async function member(): Promise<string> {
  const id = await seedUser(adminUrl, "Maya");
  await withUser(db, id, (tx) => ensureMyHousehold(tx));
  return id;
}

/** A daily summary delivered to `userId` `hoursAgo` hours ago. */
async function summarySent(userId: string, hoursAgo: number): Promise<void> {
  const routineId = uuidv7();
  await withUser(db, userId, async (tx) => {
    await tx.insert(schema.routines).values({
      id: routineId,
      userId,
      templateSlug: "daily-summary",
      templateVersion: 1,
      name: "Daily summary",
      timeZone: "Asia/Singapore",
      manifest: {},
      status: "active",
    });
    await tx.insert(schema.routineRuns).values({
      id: uuidv7(),
      routineId,
      userId,
      scheduledFor: new Date(Date.now() - hoursAgo * 3_600_000),
      templateVersion: 1,
      outcome: "result",
      deliveredMessageId: uuidv7(),
    });
  });
}

const settings = (userId: string) => withUser(db, userId, (tx) => mySummarySettings(tx, userId));

describe("summary shortcuts", () => {
  it("recognises only the exact replies", () => {
    expect(summaryShortcut("less")).toBe("less");
    expect(summaryShortcut(" Less! ")).toBe("less");
    expect(summaryShortcut("Stop summaries")).toBe("stop");
    expect(summaryShortcut("stop the daily summary please")).toBe("stop");
    expect(summaryShortcut("no more summaries")).toBe("stop");
    expect(summaryShortcut("stop")).toBeNull();
    expect(summaryShortcut("less sugar in Ava's lunch")).toBeNull();
    expect(summaryShortcut("can you summarise less often?")).toBeNull();
  });

  it("'stop summaries' turns the summary off, with a link to Settings", async () => {
    const maya = await member();
    const reply = await answerSummaryShortcut(db, maya, "stop summaries", SETTINGS);
    expect(reply).toContain(SETTINGS);
    expect((await settings(maya))?.dailySummary).toBe(false);
  });

  it("'less' turns it down only right after a summary", async () => {
    const maya = await member();
    expect(await answerSummaryShortcut(db, maya, "less", SETTINGS)).toBeNull();
    expect((await settings(maya))?.summaryLevel).toBe("full");
    await summarySent(maya, 100); // 4 days ago: too old
    expect(await answerSummaryShortcut(db, maya, "less", SETTINGS)).toBeNull();
    await summarySent(maya, 2);
    expect(await answerSummaryShortcut(db, maya, "less", SETTINGS)).toMatch(/shorter summaries/);
    expect(await settings(maya)).toMatchObject({ summaryLevel: "less", dailySummary: true });
  });

  it("leaves people without a family to the agent", async () => {
    const lone = await seedUser(adminUrl, "Lee");
    expect(await answerSummaryShortcut(db, lone, "stop summaries", SETTINGS)).toBeNull();
  });
});
