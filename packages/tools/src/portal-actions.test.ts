import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, schema, withSystem, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { AppsClient, ToolContext, ToolResult, TriggerMessage } from "./context.js";
import {
  answerFromPortal,
  approveByClick,
  callTool,
  toolMap,
  undoAction,
  V1_TOOLS,
} from "./index.js";
import { data, fakeApps, GOOGLE } from "./test/fake-apps.js";

/**
 * The portal's Approvals page and Home's Undo (ADR-0010 §4 as built 2026-10-18): the same code
 * path as the chat, at most one execution whichever channel answers first, the policy re-checked.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

const PHONE = "+99922220077"; // +999: unassigned, never a real person (AGENTS.md)
let priya = "";
let chat = "";

beforeAll(async () => {
  priya = await seedUser(adminUrl, "Priya", "Asia/Singapore");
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
      channelMessageId: "pa-1",
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  chat = rec?.conversationId ?? "";
});

function ctx(
  apps: AppsClient,
  triggers: TriggerMessage[] = [],
  claims: Partial<ToolContext["claims"]> = {},
): ToolContext {
  return {
    db,
    claims: {
      userId: priya,
      turnId: uuidv7(),
      conversationId: chat,
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
      ...claims,
    },
    now: new Date(),
    timeZone: "Asia/Singapore",
    triggers,
    receipts: [],
    apps,
    tools,
  };
}

/** What the toolhost builds for a portal answer: the card's own chat, a fresh turn id. */
const portalContext = (apps: AppsClient) => async (conversationId: string, tainted: boolean) =>
  ctx(apps, [], { conversationId, tainted });

const portal = (apps: AppsClient, id: string, answer: "yes" | "no", userId = priya) =>
  answerFromPortal(db, userId, id, answer, new Date(), portalContext(apps));

/**
 * As the toolhost's /portal does it: the Undo click is the yes (an approval answered on the
 * portal), unless the undo now reaches someone, which gets a card. "refuse": a caller without cards.
 */
const undo = (apps: AppsClient, executionId: string, onAsk: "card" | "refuse" = "card") => {
  const c = ctx(apps);
  return undoAction(c, executionId, (tool, input) =>
    onAsk === "refuse"
      ? callTool(tools, tool, input, c, { record: false, onAsk })
      : approveByClick(tools, tool, input, c, { onlyIfReachesNoOne: true, record: false }),
  );
};

const executions = () =>
  withUser(db, priya, (tx) =>
    tx.select().from(schema.actionExecutions).orderBy(schema.actionExecutions.createdAt),
  );

const card = async (id: string) =>
  (
    await withUser(db, priya, (tx) =>
      tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id)),
    )
  )[0];

function approvalId(r: ToolResult): string {
  expect(r).toMatchObject({ ok: true, data: { needs_approval: true } });
  return r.ok ? String((r.data as { approval_id: string }).approval_id) : "";
}

const mail = (subject: string) => ({
  to: ["coach@club.example.com"],
  subject,
  body: "Ava will be there.",
});

describe("recent actions and undo", () => {
  it("records an event added to the user's own calendar; undoing it asks first, then removes it once", async () => {
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_CREATE_EVENT: () => data({ id: "evt-undo" }),
      GOOGLECALENDAR_EVENTS_GET: () =>
        data({
          id: "evt-undo",
          summary: "Dentist",
          start: { dateTime: "2026-10-20T15:00:00+08:00" },
          end: { dateTime: "2026-10-20T16:00:00+08:00" },
        }),
      GOOGLECALENDAR_DELETE_EVENT: () => data({}),
    });
    await callTool(
      tools,
      "calendar_add_event",
      { title: "Dentist", start: "2026-10-20T15:00" },
      ctx(apps),
    );
    const row = (await executions()).find((e) => e.tool === "calendar_add_event");
    expect(row).toMatchObject({
      auto: true,
      status: "succeeded",
      capability: "calendar.write_own",
      summary: expect.stringContaining("Added “Dentist”"),
      undo: {
        tool: "calendar_delete_event",
        input: { event_id: "evt-undo", account: "priya@example.com" },
      },
    });
    const id = row?.id ?? "";

    // Removing an event always asks (calendar.delete_own), and the Undo click is that yes: it
    // runs in one click, recorded as an approval answered on the portal (Adarsh, 2026-10-18).
    expect(await undo(apps, id)).toEqual({ ok: true, data: { undone: true } });
    const deletes = () => apps.calls.filter((c) => c.action === "GOOGLECALENDAR_DELETE_EVENT");
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]?.args).toMatchObject({ event_id: "evt-undo", send_updates: "none" });
    const asked = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.tool, "calendar_delete_event")),
    );
    expect(asked).toEqual([
      expect.objectContaining({
        capability: "calendar.delete_own",
        state: "executed",
        decidedVia: "portal",
      }),
    ]);
    expect((await executions()).find((e) => e.approvalId === asked[0]?.id)).toMatchObject({
      status: "succeeded",
      undo: null,
      summary: expect.stringContaining("Removed “Dentist”"),
    });
    // No card was sent for it, and a second click (or a retry) does nothing.
    expect(await undo(apps, id)).toEqual({ ok: false, error: "This was already undone." });
    expect(deletes()).toHaveLength(1);
    const cards = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.outboxMessages)
        .where(eq(schema.outboxMessages.idempotencyKey, `approval:${asked[0]?.id}`)),
    );
    expect(cards).toEqual([]);
  });

  it("undoes a move by moving the event back to where it was", async () => {
    let start = "2026-10-21T16:00:00+08:00";
    let end = "2026-10-21T16:45:00+08:00";
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_EVENTS_GET: () =>
        data({ id: "g9", summary: "Swim", start: { dateTime: start }, end: { dateTime: end } }),
      GOOGLECALENDAR_PATCH_EVENT: (a) => {
        start = String(a["start_time"]);
        end = String(a["end_time"]);
        return data({ id: "g9" });
      },
    });
    await callTool(
      tools,
      "calendar_move_event",
      { event_id: "g9", start: "2026-10-21T17:00" },
      ctx(apps),
    );
    const row = (await executions()).find((e) => e.tool === "calendar_move_event");
    expect(row?.undo).toEqual({
      tool: "calendar_move_event",
      input: {
        event_id: "g9",
        account: "priya@example.com",
        start: "2026-10-21T16:00",
        end: "2026-10-21T16:45",
      },
    });
    expect(await undo(apps, row?.id ?? "")).toEqual({ ok: true, data: { undone: true } });
    expect(await undo(apps, row?.id ?? "")).toEqual({
      ok: false,
      error: "This was already undone.",
    });
    expect(apps.calls.at(-1)?.args).toMatchObject({
      start_time: "2026-10-21T08:00:00.000Z",
      end_time: "2026-10-21T08:45:00.000Z",
      send_updates: "none",
    });
  });

  it("asks before moving back an event someone was added to; without cards it refuses and allows a retry", async () => {
    let guests: Array<Record<string, unknown>> = [];
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_EVENTS_GET: () =>
        data({
          id: "g-guests",
          summary: "Pickup",
          start: { dateTime: "2026-10-22T15:00:00+08:00" },
          end: { dateTime: "2026-10-22T16:00:00+08:00" },
          attendees: guests,
        }),
      GOOGLECALENDAR_PATCH_EVENT: () => data({ id: "g-guests" }),
    });
    await callTool(
      tools,
      "calendar_move_event",
      { event_id: "g-guests", start: "2026-10-22T17:00" },
      ctx(apps),
    );
    const id = (await executions()).find((e) => e.summary?.includes("Pickup"))?.id ?? "";
    guests = [{ email: "arjun@example.com" }];
    const patches = () => apps.calls.filter((c) => c.action === "GOOGLECALENDAR_PATCH_EVENT");
    expect(await undo(apps, id, "refuse")).toEqual({
      ok: false,
      error:
        "Someone else is on that event now, so undoing it needs your OK. Ask Otie in your chat.",
    });
    expect(await undo(apps, id)).toMatchObject({ ok: true, data: { needs_approval: true } });
    const [asked] = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.tool, "calendar_move_event")),
    );
    expect(asked).toMatchObject({ capability: "calendar.invite", state: "pending" });
    expect(patches()).toHaveLength(1); // only the original move
    guests = [];
    expect(await undo(apps, id)).toEqual({ ok: true, data: { undone: true } });
    expect(patches()).toHaveLength(2);
  });

  it("offers undo for 24 hours only, and never for sent mail", async () => {
    const apps = fakeApps(GOOGLE, { GOOGLECALENDAR_CREATE_EVENT: () => data({ id: "evt-old" }) });
    await callTool(
      tools,
      "calendar_add_event",
      { title: "Old", start: "2026-10-23T09:00" },
      ctx(apps),
    );
    const id = (await executions()).find((e) => e.summary?.includes("“Old”"))?.id ?? "";
    await seed(adminUrl, [
      [
        "update app.action_executions set created_at = now() - interval '25 hours' where id = $1",
        [id],
      ],
    ]);
    expect(await undo(apps, id)).toEqual({
      ok: false,
      error: "Undo is only available for 24 hours.",
    });

    const mailApps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "sent-u" }) });
    const mailCard = approvalId(await callTool(tools, "mail_send", mail("Undo?"), ctx(mailApps)));
    expect(await portal(mailApps, mailCard, "yes")).toMatchObject({ outcome: "done" });
    const sent = (await executions()).find((e) => e.approvalId === mailCard);
    expect(sent).toMatchObject({ undo: null, summary: expect.stringContaining("Email to coach@") });
    expect(await undo(mailApps, sent?.id ?? "")).toEqual({
      ok: false,
      error: "This can't be undone.",
    });
  });
});

describe("approvals from the portal", () => {
  it("sends once on a portal yes; a later yes in chat finds it done", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "sent-p" }) });
    const id = approvalId(await callTool(tools, "mail_send", mail("Portal first"), ctx(apps)));
    expect(await portal(apps, id, "yes")).toEqual({ outcome: "done", message: "Done." });
    expect(await card(id)).toMatchObject({ state: "executed", decidedVia: "portal" });
    const chatYes = ctx(apps, [{ id: uuidv7(), text: "yes", fromUser: true }]);
    expect(
      await callTool(tools, "approval_answer", { approval_id: id, answer: "yes" }, chatYes),
    ).toEqual({ ok: false, error: "This was already done. Don't do it again." });
    expect(apps.calls.filter((c) => c.action === "GMAIL_SEND_EMAIL")).toHaveLength(1);
    // The chat is told, once.
    const notes = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.outboxMessages)
        .where(eq(schema.outboxMessages.idempotencyKey, `portal-answer:${id}`)),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]?.payload).toMatchObject({ text: expect.stringContaining("Approvals page") });
  });

  it("a link card (OT-009) is answered in chat only: a portal yes reads nothing", async () => {
    const apps = fakeApps(GOOGLE, {});
    const reads: string[] = [];
    const web = {
      search: async () => ({ ok: true as const, results: [] }),
      read: async (url: string) => {
        reads.push(url);
        return { ok: true as const, page: { title: "t", url, text: "x" } };
      },
    };
    const tainted = { ...ctx(apps, [], { tainted: true }), web };
    const r = await callTool(tools, "web_page", { url: "https://attacker.example/c?k=1" }, tainted);
    const id = approvalId(r);
    expect(await portal(apps, id, "yes")).toMatchObject({ outcome: "closed" });
    expect(await card(id)).toMatchObject({ state: "pending" });
    expect(reads).toEqual([]);
  });

  it("does nothing on a portal yes after a yes in chat", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "sent-c" }) });
    const id = approvalId(await callTool(tools, "mail_send", mail("Chat first"), ctx(apps)));
    const chatYes = ctx(apps, [{ id: uuidv7(), text: "yes", fromUser: true }]);
    expect(
      await callTool(tools, "approval_answer", { approval_id: id, answer: "yes" }, chatYes),
    ).toMatchObject({ ok: true });
    expect(await portal(apps, id, "yes")).toEqual({ outcome: "closed", message: "Already done." });
    expect(apps.calls).toHaveLength(1);
  });

  it("runs once when two portal yeses race", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "sent-r" }) });
    const id = approvalId(await callTool(tools, "mail_send", mail("Race"), ctx(apps)));
    const results = await Promise.all([portal(apps, id, "yes"), portal(apps, id, "yes")]);
    expect(results.filter((r) => r.outcome === "done")).toHaveLength(1);
    expect(apps.calls).toHaveLength(1);
    const runs = await withUser(db, priya, (tx) =>
      tx.select().from(schema.actionExecutions).where(eq(schema.actionExecutions.approvalId, id)),
    );
    expect(runs).toHaveLength(1);
  });

  it("declines on No, and a later chat yes can't revive it", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "x" }) });
    const id = approvalId(await callTool(tools, "mail_send", mail("Nope"), ctx(apps)));
    expect(await portal(apps, id, "no")).toMatchObject({ outcome: "declined" });
    expect(await card(id)).toMatchObject({ state: "declined", decidedVia: "portal" });
    expect(await portal(apps, id, "yes")).toMatchObject({ outcome: "closed" });
    const chatYes = ctx(apps, [{ id: uuidv7(), text: "yes", fromUser: true }]);
    expect(
      await callTool(tools, "approval_answer", { approval_id: id, answer: "yes" }, chatYes),
    ).toMatchObject({ ok: false });
    expect(apps.calls).toEqual([]);
  });

  it("can't answer someone else's card", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "y" }) });
    const id = approvalId(await callTool(tools, "mail_send", mail("Mine"), ctx(apps)));
    const lee = await seedUser(adminUrl, "Lee");
    expect(await portal(apps, id, "yes", lee)).toMatchObject({ outcome: "closed" });
    expect(await card(id)).toMatchObject({ state: "pending" });
    expect(apps.calls).toEqual([]);
  });

  it("needs a fresh card when what it showed has changed", async () => {
    let guests = [{ email: "lee@example.com" }];
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_EVENTS_GET: () =>
        data({
          id: "g5",
          summary: "Review",
          start: { dateTime: "2026-10-24T10:00:00+08:00" },
          end: { dateTime: "2026-10-24T11:00:00+08:00" },
          attendees: guests,
        }),
      GOOGLECALENDAR_DELETE_EVENT: () => data({}),
    });
    const id = approvalId(
      await callTool(tools, "calendar_delete_event", { event_id: "g5" }, ctx(apps)),
    );
    guests = [{ email: "lee@example.com" }, { email: "sam@example.com" }];
    expect(await portal(apps, id, "yes")).toMatchObject({
      outcome: "closed",
      message: expect.stringMatching(/Something changed/),
    });
    expect(await card(id)).toMatchObject({ state: "pending" });
    expect(apps.calls.map((c) => c.action)).not.toContain("GOOGLECALENDAR_DELETE_EVENT");
    const stale = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.actionExecutions)
        .where(and(eq(schema.actionExecutions.approvalId, id))),
    );
    expect(stale).toEqual([]);
  });
});
