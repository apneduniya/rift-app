import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, schema, withSystem, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { AppsClient, ToolContext, ToolResult, TriggerMessage } from "./context.js";
import { callTool, isExplicitYes, toolMap, V1_TOOLS } from "./index.js";
import { data, fakeApps, GOOGLE, MICROSOFT } from "./test/fake-apps.js";

/**
 * Writes to mail, calendars and Teams through the action policy (ADR-0010), and the approval
 * card round trip: card → the user's explicit yes in a later turn → done once.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

const PHONE = "+99922220031"; // +999: unassigned, never a real person (AGENTS.md)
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
      channelMessageId: "w-1",
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  chat = rec?.conversationId ?? "";
});

const said = (text: string, extra: Partial<TriggerMessage> = {}): TriggerMessage => ({
  id: uuidv7(),
  text,
  fromUser: true,
  ...extra,
});

function ctx(apps: AppsClient, triggers: TriggerMessage[] = []): ToolContext {
  return {
    db,
    claims: {
      userId: priya,
      turnId: uuidv7(),
      conversationId: chat,
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
    },
    // Real time: approval expiry is checked by the database's clock.
    now: new Date(),
    timeZone: "Asia/Singapore",
    triggers,
    receipts: [],
    apps,
  };
}

const card = async (id: string) =>
  (
    await withUser(db, priya, (tx) =>
      tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id)),
    )
  )[0];

const outbox = (key: string) =>
  withUser(db, priya, (tx) =>
    tx.select().from(schema.outboxMessages).where(eq(schema.outboxMessages.idempotencyKey, key)),
  );

function approvalId(r: ToolResult): string {
  expect(r).toMatchObject({ ok: true, data: { needs_approval: true } });
  return r.ok ? String((r.data as { approval_id: string }).approval_id) : "";
}

const created = () => data({ id: "evt-new" });

describe("calendar writes", () => {
  it("adds an event to the user's own calendar straight away", async () => {
    const apps = fakeApps(GOOGLE, { GOOGLECALENDAR_CREATE_EVENT: created });
    const r = await callTool(
      tools,
      "calendar_add_event",
      { title: "Dentist", start: "2026-10-20T15:00" },
      ctx(apps),
    );
    expect(r).toMatchObject({ ok: true, data: { added: true, id: "evt-new" } });
    expect(apps.calls.find((c) => c.action !== "GOOGLECALENDAR_EVENTS_LIST")).toEqual({
      action: "GOOGLECALENDAR_CREATE_EVENT",
      account: "priya@example.com",
      args: expect.objectContaining({
        summary: "Dentist",
        start_datetime: "2026-10-20T15:00:00",
        end_datetime: "2026-10-20T16:00:00",
        timezone: "Asia/Singapore",
        send_updates: "none",
        create_meeting_room: false,
      }),
    });
  });

  it("makes an all-day Outlook event end at the next midnight", async () => {
    const apps = fakeApps(MICROSOFT, { OUTLOOK_CALENDAR_CREATE_EVENT: created });
    await callTool(
      tools,
      "calendar_add_event",
      { title: "Holiday", date: "2026-10-20" },
      ctx(apps),
    );
    expect(apps.calls.at(-1)?.args).toMatchObject({
      start_datetime: "2026-10-20T00:00:00",
      end_datetime: "2026-10-21T00:00:00",
      is_all_day: true,
      time_zone: "Asia/Singapore",
    });
  });

  it("doesn't add an event that's already there when a request is repeated", async () => {
    const sportsDay = {
      id: "evt-there",
      summary: "Sports Day at Maple Grove",
      start: { dateTime: "2026-11-13T08:30:00+08:00" },
      end: { dateTime: "2026-11-13T12:30:00+08:00" },
    };
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_EVENTS_LIST: () => data({ items: [sportsDay] }),
      GOOGLECALENDAR_CREATE_EVENT: created,
    });
    const add = (title: string, start: string) =>
      callTool(tools, "calendar_add_event", { title, start, end: "2026-11-13T12:30" }, ctx(apps));
    expect(await add("Sports Day", "2026-11-13T08:30")).toMatchObject({
      ok: true,
      data: { added: false, already_there: true },
    });
    expect(apps.calls.map((c) => c.action)).toEqual(["GOOGLECALENDAR_EVENTS_LIST"]);
    // Another time, or another name at that time, is a new event.
    expect(await add("Sports Day", "2026-11-13T09:00")).toMatchObject({ data: { added: true } });
    expect(await add("Swim gala", "2026-11-13T08:30")).toMatchObject({ data: { added: true } });
  });

  it("asks which account when there are several and none is named", async () => {
    const two = fakeApps([...GOOGLE, ...MICROSOFT]);
    const r = await callTool(
      tools,
      "calendar_add_event",
      { title: "Dentist", start: "2026-10-20T15:00" },
      ctx(two),
    );
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringContaining("priya@example.com, priya@work.example.org"),
    });
    expect(two.calls).toEqual([]);
  });

  it("sends a card instead of inviting guests", async () => {
    const apps = fakeApps(GOOGLE, { GOOGLECALENDAR_CREATE_EVENT: created });
    const c = ctx(apps);
    const id = approvalId(
      await callTool(
        tools,
        "calendar_add_event",
        { title: "Parent-teacher", start: "2026-10-21T18:00", invite: ["Arjun@Example.com"] },
        c,
      ),
    );
    expect(apps.calls).toEqual([]);
    expect(await card(id)).toMatchObject({ capability: "calendar.invite", state: "pending" });
    const [msg] = await outbox(`approval:${id}`);
    expect(msg?.payload).toMatchObject({
      text: expect.stringContaining("invite arjun@example.com"),
      choices: [
        { id: "1", label: "Yes" },
        { id: "2", label: "No" },
      ],
    });
  });

  it("moves an event with nobody else on it, keeping its length", async () => {
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_EVENTS_GET: () =>
        data({
          id: "g1",
          summary: "Swim",
          start: { dateTime: "2026-10-20T16:00:00+08:00" },
          end: { dateTime: "2026-10-20T16:45:00+08:00" },
          attendees: [{ email: "priya@example.com", self: true }],
        }),
      GOOGLECALENDAR_PATCH_EVENT: () => data({ id: "g1" }),
    });
    const r = await callTool(
      tools,
      "calendar_move_event",
      { event_id: "g1", start: "2026-10-20T17:00" },
      ctx(apps),
    );
    expect(r).toMatchObject({ ok: true, data: { moved: true } });
    expect(apps.calls[1]?.args).toMatchObject({
      start_time: "2026-10-20T09:00:00.000Z",
      end_time: "2026-10-20T09:45:00.000Z",
      send_updates: "none",
    });
  });

  it("asks before moving or removing an event that has guests (looked up, not trusted)", async () => {
    const apps = fakeApps(MICROSOFT, {
      OUTLOOK_GET_EVENT: () =>
        data({
          subject: "Design review",
          start: { dateTime: "2026-10-20T06:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-10-20T07:00:00.0000000", timeZone: "UTC" },
          attendees: [
            { emailAddress: { address: "priya@work.example.org" } },
            { emailAddress: { address: "Lee@Work.Example.org" } },
          ],
        }),
    });
    const moved = approvalId(
      await callTool(
        tools,
        "calendar_move_event",
        { event_id: "o1", start: "2026-10-20T15:00" },
        ctx(apps),
      ),
    );
    expect((await outbox(`approval:${moved}`))[0]?.payload).toMatchObject({
      text: expect.stringMatching(/Move “Design review”.*from Tue 20 Oct, 2:00 pm[\s\S]*lee@work/),
    });
    const removed = approvalId(
      await callTool(tools, "calendar_delete_event", { event_id: "o1" }, ctx(apps)),
    );
    expect(await card(removed)).toMatchObject({ capability: "calendar.delete_own" });
    expect(apps.calls.map((c) => c.action)).toEqual(["OUTLOOK_GET_EVENT", "OUTLOOK_GET_EVENT"]);
  });

  it("asks before removing an event even with nobody else on it (no undo)", async () => {
    const apps = fakeApps(MICROSOFT, {
      OUTLOOK_GET_EVENT: () =>
        data({
          subject: "Dentist",
          start: { dateTime: "2026-10-21T02:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-10-21T03:00:00.0000000", timeZone: "UTC" },
          attendees: [],
        }),
    });
    const removed = approvalId(
      await callTool(tools, "calendar_delete_event", { event_id: "o2" }, ctx(apps)),
    );
    expect(await card(removed)).toMatchObject({ capability: "calendar.delete_own" });
    expect(apps.calls.map((c) => c.action)).toEqual(["OUTLOOK_GET_EVENT"]);
  });
});

describe("mail writes", () => {
  const mail = {
    to: ["coach@club.example.com"],
    subject: "Saturday",
    body: "Ava will be there.",
  };

  it("saves drafts without asking", async () => {
    const apps = fakeApps(MICROSOFT, { OUTLOOK_CREATE_DRAFT: () => data({ id: "d1" }) });
    expect(await callTool(tools, "mail_draft", mail, ctx(apps))).toMatchObject({
      ok: true,
      data: { drafted: true, id: "d1", account: "priya@work.example.org" },
    });
    expect(apps.calls[0]?.args).toEqual({
      subject: "Saturday",
      body: "Ava will be there.",
      is_html: false,
      to_recipients: ["coach@club.example.com"],
    });
  });

  it("never sends without the user's yes, and sends exactly once after it", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "sent-1" }) });
    const id = approvalId(await callTool(tools, "mail_send", mail, ctx(apps)));
    expect(apps.calls).toEqual([]);
    expect((await outbox(`approval:${id}`))[0]?.payload).toMatchObject({
      text: expect.stringContaining("To: coach@club.example.com"),
    });

    // Asking again with the same email reuses the open card.
    expect(approvalId(await callTool(tools, "mail_send", mail, ctx(apps)))).toBe(id);

    const yes = ctx(apps, [said("Yes, send it!")]);
    const answer = { approval_id: id, answer: "yes" };
    expect(await callTool(tools, "approval_answer", answer, yes)).toMatchObject({
      ok: true,
      data: { approved: true, done: { sent: true, id: "sent-1" } },
    });
    expect(apps.calls).toEqual([
      expect.objectContaining({
        action: "GMAIL_SEND_EMAIL",
        account: "priya@example.com",
        args: expect.objectContaining({ recipient_email: "coach@club.example.com" }),
      }),
    ]);
    expect(await card(id)).toMatchObject({ state: "executed", decidedVia: "chat" });
    const [run] = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.actionExecutions)
        .where(eq(schema.actionExecutions.idempotencyKey, `approval:${id}`)),
    );
    expect(run).toMatchObject({ status: "succeeded", evidence: { id: "sent-1" } });

    // A second yes (or a retried call) never sends again.
    expect(await callTool(tools, "approval_answer", answer, yes)).toMatchObject({ ok: false });
    expect(apps.calls).toHaveLength(1);
  });

  it("doesn't count a reaction, 'ok', the card's own turn, or a model's say-so", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "s" }) });
    const first = ctx(apps);
    const id = approvalId(
      await callTool(tools, "mail_send", { ...mail, subject: "Consent checks" }, first),
    );
    const answer = { approval_id: id, answer: "yes" };
    const tries: ToolContext[] = [
      { ...first, triggers: [said("yes")] }, // same turn as the card
      ctx(apps, []), // no user message at all
      ctx(apps, [said("👍", { reaction: true })]),
      ctx(apps, [said("ok")]),
      ctx(apps, [said("yes", { fromUser: false })]), // a forward or someone else
    ];
    for (const t of tries)
      expect(await callTool(tools, "approval_answer", answer, t)).toMatchObject({ ok: false });
    expect(apps.calls).toEqual([]);
    expect(await card(id)).toMatchObject({ state: "pending" });

    // "no" closes it.
    expect(
      await callTool(
        tools,
        "approval_answer",
        { ...answer, answer: "no" },
        ctx(apps, [said("no")]),
      ),
    ).toMatchObject({ ok: true, data: { cancelled: true } });
    expect(await card(id)).toMatchObject({ state: "declined" });
  });

  it("lets a bare yes answer only the newest card in the chat", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "s" }) });
    const older = approvalId(
      await callTool(tools, "mail_send", { ...mail, subject: "Older" }, ctx(apps)),
    );
    const newer = approvalId(
      await callTool(tools, "mail_send", { ...mail, subject: "Newer" }, ctx(apps)),
    );
    const yes = ctx(apps, [said("1")]);
    expect(
      await callTool(tools, "approval_answer", { approval_id: older, answer: "yes" }, yes),
    ).toMatchObject({ ok: false, error: expect.stringContaining("newer card") });
    expect(
      await callTool(tools, "approval_answer", { approval_id: newer, answer: "yes" }, yes),
    ).toMatchObject({ ok: true });
    expect(apps.calls.map((c) => c.args["subject"])).toEqual(["Newer"]);
  });

  it("doesn't take a '1' meant for a later question as a yes to the card", async () => {
    const apps = fakeApps(GOOGLE, { GMAIL_SEND_EMAIL: () => data({ id: "s" }) });
    const first = ctx(apps);
    const id = approvalId(
      await callTool(tools, "mail_send", { ...mail, subject: "Ambiguous" }, first),
    );
    // Plain words in the card's own turn don't get in the way.
    await callTool(tools, "send_to_user", { text: "Here's the email for you to check." }, first);
    expect(
      await callTool(
        tools,
        "approval_answer",
        { approval_id: id, answer: "yes" },
        ctx(apps, [said("ok")]),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("clear yes") });
    // A later turn: Rift asks something else with numbered choices.
    await callTool(
      tools,
      "send_to_user",
      { text: "Which day for swim?", choices: ["Sat", "Sun"] },
      ctx(apps, [said("also, swim this weekend?")]),
    );
    const one = ctx(apps, [said("1")]);
    expect(
      await callTool(tools, "approval_answer", { approval_id: id, answer: "yes" }, one),
    ).toMatchObject({ ok: false, error: expect.stringContaining("sent to them again") });
    expect(apps.calls).toEqual([]);
    expect(await outbox(`approval:${id}:${one.claims.turnId}`)).toHaveLength(1);
    // Now the card is the last thing asked: a yes in the next message counts.
    expect(
      await callTool(
        tools,
        "approval_answer",
        { approval_id: id, answer: "yes" },
        ctx(apps, [said("yes")]),
      ),
    ).toMatchObject({ ok: true });
    expect(apps.calls).toHaveLength(1);
  });

  it("needs a fresh card when what the card showed has changed", async () => {
    let guests = [{ email: "arjun@example.com" }];
    const apps = fakeApps(GOOGLE, {
      GOOGLECALENDAR_EVENTS_GET: () =>
        data({
          summary: "Dinner",
          start: { dateTime: "2026-10-22T19:00:00+08:00" },
          attendees: guests,
        }),
      GOOGLECALENDAR_DELETE_EVENT: () => data({}),
    });
    const id = approvalId(
      await callTool(tools, "calendar_delete_event", { event_id: "g9" }, ctx(apps)),
    );
    guests = [{ email: "arjun@example.com" }, { email: "meera@example.com" }];
    expect(
      await callTool(
        tools,
        "approval_answer",
        { approval_id: id, answer: "yes" },
        ctx(apps, [said("yes")]),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(apps.calls.some((c) => c.action === "GOOGLECALENDAR_DELETE_EVENT")).toBe(false);
  });
});

describe("Teams", () => {
  it("posts only after a card naming the chat's people, which code looked up", async () => {
    const apps = fakeApps(MICROSOFT, {
      MICROSOFT_TEAMS_GET_CHAT: () =>
        data({
          topic: "Swim parents",
          members: [
            { email: "priya@work.example.org", displayName: "Priya" },
            { email: "lee@work.example.org", displayName: "Lee" },
          ],
        }),
      MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE: () => data({ id: "msg-1" }),
    });
    const id = approvalId(
      await callTool(
        tools,
        "teams_send_message",
        { chat_id: "19:abc@thread.v2", text: "Running 5 min late" },
        ctx(apps),
      ),
    );
    expect(await card(id)).toMatchObject({ capability: "apps.send" });
    expect((await outbox(`approval:${id}`))[0]?.payload).toMatchObject({
      text: expect.stringContaining("“Swim parents” with Lee"),
    });
    expect(
      await callTool(
        tools,
        "approval_answer",
        { approval_id: id, answer: "yes" },
        ctx(apps, [said("yes")]),
      ),
    ).toMatchObject({ ok: true, data: { done: { posted: true, id: "msg-1" } } });
    expect(apps.calls.at(-1)).toMatchObject({
      action: "MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE",
      args: { chat_id: "19:abc@thread.v2", content: "Running 5 min late", content_type: "text" },
    });
  });
});

describe("approvals are private-chat only", () => {
  it("never creates a card in a group or a routine run", async () => {
    const apps = fakeApps(GOOGLE);
    const base = ctx(apps);
    const inGroup: ToolContext = {
      ...base,
      claims: { ...base.claims, scope: { kind: "group", groupId: uuidv7() } },
    };
    const routine: ToolContext = {
      ...base,
      claims: {
        ...base.claims,
        run: { kind: "automation", routineId: uuidv7(), mode: "do_it" },
      },
    };
    const send = { to: ["a@example.com"], subject: "x", body: "y" };
    for (const c of [inGroup, routine])
      expect(await callTool(tools, "mail_send", send, c)).toMatchObject({ ok: false });
  });

  it("reads only an explicit yes", () => {
    for (const t of ["yes", "Yes!", "1", "yes, send it", "Go ahead."])
      expect(isExplicitYes(t)).toBe(true);
    for (const t of ["ok", "sure", "👍", "yes but change the time", "yesterday", "no"])
      expect(isExplicitYes(t)).toBe(false);
  });
});
