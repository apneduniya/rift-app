import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, schema, withSystem, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { ToolContext } from "./context.js";
import { callTool, toolMap, V1_TOOLS } from "./index.js";
import type { TurnClaims } from "./turn-token.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PHONE = "+99977770001";
let priya = "";
let conversationId = "";

beforeAll(async () => {
  priya = await seedUser(adminUrl, "Priya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), priya, PHONE],
    ],
  ]);
  const rec = await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: PHONE,
      channelMessageId: "r1",
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  conversationId = rec?.conversationId ?? "";
});

function ctx(over: Partial<TurnClaims> = {}): ToolContext {
  return {
    db,
    claims: {
      userId: priya,
      turnId: uuidv7(),
      conversationId,
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
      ...over,
    },
    now: new Date("2026-10-12T09:00:00+08:00"),
    timeZone: "Asia/Singapore",
    triggers: [],
    receipts: [],
    pageBaseUrl: "https://p.rift.example.com",
  };
}
const data = <T>(r: unknown) => (r as { data: T }).data;

describe("routines (updates-and-pages §3.4)", () => {
  it("creates a morning brief from its template, next run in the user's zone", async () => {
    const r = await callTool(tools, "routine_upsert", { template: "morning-brief" }, ctx());
    expect(r).toMatchObject({
      ok: true,
      data: { name: "Morning brief", next_run: "Tue 13 Oct, 7:30 am", mode: "do_it" },
    });
  });

  it("changes the time, lists, pauses and deletes", async () => {
    const id =
      data<{ routines: { id: string }[] }>(await callTool(tools, "routine_list", {}, ctx()))
        .routines[0]?.id ?? "";
    await callTool(
      tools,
      "routine_upsert",
      { routine_id: id, schedule: { rrule: "FREQ=DAILY", at: "06:45" } },
      ctx(),
    );
    const after = data<{ routines: { at: string; next_run: string }[] }>(
      await callTool(tools, "routine_list", {}, ctx()),
    ).routines[0];
    expect(after).toMatchObject({ at: "06:45", next_run: "Tue 13 Oct, 6:45 am" });
    expect(
      await callTool(tools, "routine_control", { routine_id: id, action: "pause" }, ctx()),
    ).toMatchObject({ ok: true });
    expect(
      await callTool(tools, "routine_control", { routine_id: id, action: "delete" }, ctx()),
    ).toMatchObject({ ok: true });
    expect(
      data<{ routines: unknown[] }>(await callTool(tools, "routine_list", {}, ctx())).routines,
    ).toEqual([]);
  });

  it("needs instructions for a custom routine", async () => {
    expect(await callTool(tools, "routine_upsert", { template: "custom" }, ctx())).toMatchObject({
      ok: false,
    });
  });
});

async function runFor(turnId: string): Promise<string> {
  const routineId = uuidv7();
  const runId = uuidv7();
  await withUser(db, priya, async (tx) => {
    await tx.insert(schema.routines).values({
      id: routineId,
      userId: priya,
      templateSlug: "morning-brief",
      templateVersion: 1,
      name: "Morning brief",
      timeZone: "Asia/Singapore",
      manifest: {},
      status: "active",
    });
    await tx.insert(schema.routineRuns).values({
      id: runId,
      routineId,
      userId: priya,
      scheduledFor: new Date(),
      templateVersion: 1,
      turnId,
    });
  });
  return runId;
}
const automation = (turnId: string): ToolContext => ({
  ...ctx({ turnId, run: { kind: "automation", routineId: uuidv7(), mode: "do_it" } }),
  manifest: ["calendar.read", "mail.read", "memory.read", "message.self"],
});
describe("routine runs report only through routine_report", () => {
  const doc = {
    v: 1,
    title: "Tue 13 Oct",
    sections: [
      {
        key: "today",
        title: "Today",
        blocks: [
          {
            type: "item",
            when: "4:00pm",
            title: "Swim",
            who: "Ava",
            source: { label: "family calendar" },
          },
        ],
      },
    ],
  };

  it("can't message the user directly", async () => {
    expect(
      await callTool(tools, "send_to_user", { text: "hi" }, automation(uuidv7())),
    ).toMatchObject({ ok: false });
  });

  it("stores a valid result once", async () => {
    const turnId = uuidv7();
    const runId = await runFor(turnId);
    expect(
      await callTool(
        tools,
        "routine_report",
        { outcome: { kind: "result", doc } },
        automation(turnId),
      ),
    ).toMatchObject({ ok: true });
    expect(
      await callTool(
        tools,
        "routine_report",
        { outcome: { kind: "result", doc } },
        automation(turnId),
      ),
    ).toMatchObject({ ok: false });
    const [run] = await withUser(db, priya, (tx) =>
      tx.select().from(schema.routineRuns).where(eq(schema.routineRuns.id, runId)),
    );
    expect(run).toMatchObject({ outcome: "result", urgency: "normal" });
  });

  it("rejects sections the template doesn't have, and missing required ones", async () => {
    const turnId = uuidv7();
    await runFor(turnId);
    const bad = { ...doc, sections: [{ key: "gossip", blocks: [] }] };
    expect(
      await callTool(
        tools,
        "routine_report",
        { outcome: { kind: "result", doc: bad } },
        automation(turnId),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("gossip") });
  });

  it("is not available in chats", async () => {
    expect(
      await callTool(
        tools,
        "routine_report",
        { outcome: { kind: "nothing_to_report", reason: "x" } },
        ctx(),
      ),
    ).toMatchObject({ ok: false });
  });
});

describe("pages", () => {
  it("publishes a page, lists it, and revokes it", async () => {
    const doc = {
      v: 1,
      title: "School list",
      sections: [
        { key: "main", blocks: [{ type: "bullets", items: ["2 notebooks", "Water bottle"] }] },
      ],
    };
    const r = data<{ page_id: string; url: string }>(
      await callTool(tools, "page_publish", { doc }, ctx()),
    );
    expect(r.url).toMatch(/^https:\/\/p\.rift\.example\.com\/p\/[A-Za-z0-9_-]{43}$/);
    const listed = data<{ pages: { id: string }[] }>(
      await callTool(tools, "page_manage", { action: "list" }, ctx()),
    );
    expect(listed.pages.map((p) => p.id)).toContain(r.page_id);
    await callTool(tools, "page_manage", { action: "revoke", page_id: r.page_id }, ctx());
    const after = data<{ pages: { id: string }[] }>(
      await callTool(tools, "page_manage", { action: "list" }, ctx()),
    );
    expect(after.pages.map((p) => p.id)).not.toContain(r.page_id);
  });

  it("needs exactly one of doc or run_id", async () => {
    expect(await callTool(tools, "page_publish", {}, ctx())).toMatchObject({ ok: false });
  });
});
