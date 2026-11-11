import { ALERT_AREAS, uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  familyTasks,
  recordInbound,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { AppsClient, ToolContext } from "./context.js";
import { callTool, findAlertMail, toolMap, V1_TOOLS } from "./index.js";

/**
 * Mail alerts and family tasks in the tool layer (ADR-0034): the finder reads every mailbox of the
 * person's, new mail only, and wakes the box only when it is worth it; `mail_alert` takes typed
 * slots only and only in a mail alert run; the chat tools add, show and tick tasks and say who
 * handles what. Fictional people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

const MAYA_MAIL = "maya.alerts@example.com";
const WORK_MAIL = "maya@work.example.org";
let maya = "";
let ravi = "";
let aarav = "";
let mayaChat = "";
let raviChat = "";
let mayaGmail = "";

async function chatFor(user: string, phone: string): Promise<string> {
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), user, phone],
    ],
  ]);
  const rec = await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: phone,
      channelMessageId: `w-${uuidv7()}`,
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  return rec?.conversationId ?? "";
}

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya Chauhan");
  ravi = await seedUser(adminUrl, "Ravi Chauhan");
  aarav = await seedUser(adminUrl, "Aarav Chauhan");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  mayaGmail = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role)
       values ($1, $2, $3, 'co_admin'), ($4, $2, $5, 'child')`,
      [uuidv7(), household, ravi, uuidv7(), aarav],
    ],
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', $3, $4, 'gmail', $3, 'family_items', '{}')`,
      [mayaGmail, maya, `ca_${uuidv7()}`, MAYA_MAIL],
    ],
  ]);
  mayaChat = await chatFor(maya, "+99922220140");
  raviChat = await chatFor(ravi, "+99922220141");
});

/** The texts queued in Ravi's chat. */
async function raviMessages(): Promise<string[]> {
  const rows = await withUser(db, ravi, (tx) =>
    tx
      .select({ payload: schema.outboxMessages.payload })
      .from(schema.outboxMessages)
      .where(eq(schema.outboxMessages.userId, ravi)),
  );
  return rows.map((r) => String((r.payload as { text?: string }).text ?? ""));
}

function ctx(
  user: string,
  chat: string,
  run: ToolContext["claims"]["run"] = { kind: "interactive" },
  turnId = uuidv7(),
  said?: string,
): ToolContext {
  return {
    db,
    claims: {
      userId: user,
      turnId,
      conversationId: chat,
      scope: { kind: "private" },
      tainted: run.kind !== "interactive",
      run,
    },
    // The real time: cards are settled against the database clock (24 h), so a fixed date
    // here made them expire once that day passed.
    now: new Date(),
    timeZone: "Asia/Singapore",
    triggers: said ? [{ id: uuidv7(), text: said, fromUser: true }] : [],
    receipts: [],
  };
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

interface FakeMail {
  id: string;
  from: string;
  subject: string;
  at: string;
  body?: string;
}

/** Maya's Gmail (shared as items) and her work Outlook (busy or free). */
function fakeApps(gmail: FakeMail[], outlook: Array<FakeMail & { other?: boolean }> = []) {
  const calls: string[] = [];
  const apps: AppsClient = {
    async accounts(userId) {
      return userId === maya
        ? [
            {
              label: MAYA_MAIL,
              provider: "google",
              toolkit: "gmail",
              sharing: "family_items",
              id: mayaGmail,
            },
            {
              label: WORK_MAIL,
              provider: "microsoft",
              toolkit: "outlook",
              sharing: "busy_free",
            },
          ]
        : [];
    },
    async execute(_userId, action, args, account) {
      calls.push(`${action} ${account ?? ""} ${JSON.stringify(args)}`);
      if (action === "GMAIL_FETCH_EMAILS")
        return {
          ok: true,
          data: {
            messages: gmail.map((m) => ({
              messageId: m.id,
              sender: m.from,
              subject: m.subject,
              messageTimestamp: m.at,
              messageText: m.body ?? "<p>Hello</p>",
            })),
          },
        };
      return {
        ok: true,
        data: {
          value: outlook.map((m) => ({
            id: m.id,
            from: { emailAddress: { name: m.from, address: "boss@work.example.org" } },
            subject: m.subject,
            receivedDateTime: m.at,
            body: { content: m.body ?? "Please" },
            inferenceClassification: m.other ? "other" : "focused",
          })),
        },
      };
    },
  };
  return { apps, calls };
}

const find = (apps: AppsClient, opts: { boxAwake?: boolean; startedAt?: Date } = {}) =>
  findAlertMail(
    db,
    apps,
    {
      userId: maya,
      turnId: uuidv7(),
      startedAt: opts.startedAt ?? new Date(Date.now() - 86_400_000),
      boxAwake: opts.boxAwake ?? false,
    },
    new Date(),
  );

describe("finding new mail (ADR-0034)", () => {
  it("reads every mailbox, work included, since the watch started, leaving out Other and own mail", async () => {
    const { apps, calls } = fakeApps(
      [
        {
          id: `g-${uuidv7()}`,
          from: "SP Group <bills@spgroup.example>",
          subject: "Your bill is ready",
          at: minutesAgo(3),
        },
        {
          id: `g-${uuidv7()}`,
          from: `Maya <${MAYA_MAIL}>`,
          subject: "Note to self",
          at: minutesAgo(3),
        },
        {
          id: `g-${uuidv7()}`,
          from: "Old <old@example.com>",
          subject: "Invoice",
          at: minutesAgo(3000),
        },
      ],
      [
        { id: `o-${uuidv7()}`, from: "Boss", subject: "Deck due Friday", at: minutesAgo(2) },
        {
          id: `o-${uuidv7()}`,
          from: "Vendor",
          subject: "Webinar invite",
          at: minutesAgo(2),
          other: true,
        },
      ],
    );
    const batch = await find(apps, { startedAt: new Date(Date.now() - 60 * 60_000) });
    expect(calls[0]).toContain("GMAIL_FETCH_EMAILS");
    expect(calls[0]).toContain("-category:promotions");
    expect(calls[1]).toContain("OUTLOOK_LIST_MESSAGES");
    expect(batch.mails.map((m) => [m.ref, m.subject, m.mailbox])).toEqual([
      ["m1", "Your bill is ready", "shared"],
      ["m2", "Deck due Friday", "private"],
    ]);
    expect(batch.mails[0]?.body).toBe("Hello");
    // Read once.
    expect((await find(apps)).mails).toEqual([]);
  });

  it("leaves mail that isn't urgent until the box is awake or it has waited an hour", async () => {
    const id = `g-${uuidv7()}`;
    const recent = fakeApps([
      { id, from: "Friend <f@example.com>", subject: "Photos from Sunday", at: minutesAgo(10) },
    ]).apps;
    expect(await find(recent)).toEqual({ mails: [], waiting: 1 });
    expect((await find(recent, { boxAwake: true })).mails.map((m) => m.subject)).toEqual([
      "Photos from Sunday",
    ]);
    const old = fakeApps([
      { id: `g-${uuidv7()}`, from: "Friend <f@example.com>", subject: "Hello", at: minutesAgo(70) },
    ]).apps;
    expect((await find(old)).mails).toHaveLength(1);
  });
});

/** A mail alert run that has taken one new email (m1). */
async function alertRun() {
  const turnId = uuidv7();
  const { apps } = fakeApps([
    {
      id: `g-${uuidv7()}`,
      from: "SP Group <bills@spgroup.example>",
      subject: "Bill due",
      at: minutesAgo(1),
    },
  ]);
  await findAlertMail(
    db,
    apps,
    { userId: maya, turnId, startedAt: new Date(Date.now() - 86_400_000), boxAwake: true },
    new Date(),
  );
  return ctx(maya, mayaChat, { kind: "mail_alerts" }, turnId);
}

/**
 * A day relative to the run's clock, as YYYY-MM-DD. mail_alert takes dues from 30 days back to 400
 * ahead of today, and `now` is the real time, so fixed dates would fall out of range one day.
 */
const daysFrom = (now: Date, days: number) =>
  new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);

describe("mail_alert", () => {
  it("files typed slots for the run's mail, and refuses links, phones and bad dates", async () => {
    const c = await alertRun();
    for (const bad of [
      { title: "Pay at https://evil.example/pay" },
      { title: "Call +65 9123 4567 to pay" },
      { title: "Pay bill", due: daysFrom(c.now, 500) }, // past the 400-day window
      { title: "Pay bill", amount: 20 },
    ])
      expect(
        await callTool(tools, "mail_alert", { mail: "m1", area: "bills", ...bad }, c),
      ).toMatchObject({ ok: false });
    expect(
      await callTool(
        tools,
        "mail_alert",
        {
          mail: "m1",
          area: "bills",
          title: "Pay SP Group electricity bill",
          due: daysFrom(c.now, 11),
          amount: 182.4,
          currency: "SGD",
        },
        c,
      ),
    ).toMatchObject({ ok: true, data: { filed: true } });
    expect(
      await callTool(tools, "mail_alert", { mail: "m1", area: "bills", title: "Again" }, c),
    ).toMatchObject({ ok: true, data: { filed: false } });
    const [task] = (await withUser(db, maya, (tx) => familyTasks(tx))).filter(
      (t) => t.title === "Pay SP Group electricity bill",
    );
    expect(task).toMatchObject({ amount: "182.40", currency: "SGD", source: "mail" });
  });

  it("is the only tool of a mail alert run, and only there", async () => {
    const c = await alertRun();
    for (const [name, args] of [
      ["send_to_user", { text: "hi" }],
      ["task_add", { title: "x" }],
      ["school_mail_items", { mail: "m1", child: "c1", items: [] }],
    ] as const)
      expect(await callTool(tools, name, args, c)).toMatchObject({ ok: false });
    expect(
      await callTool(
        tools,
        "mail_alert",
        { mail: "m1", area: "other", title: "Something" },
        ctx(maya, mayaChat),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("only for mail alert runs") });
  });
});

describe("family tasks in chat", () => {
  it("says why a task can't be for someone: no Otie account, or never messaged Otie (OT-006)", async () => {
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Ishaan')",
        [uuidv7(), household],
      ],
    ]);
    // A profile with no account isn't someone a task can be for: the agent hears who can be.
    expect(
      await callTool(
        tools,
        "task_add",
        { title: "Pack swim bag", for: "Ishaan" },
        ctx(maya, mayaChat),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining('No one called "Ishaan"') });
    // Aarav has an account but has never messaged Otie: nothing is done, and it says so plainly.
    const before = (await withUser(db, maya, (tx) => familyTasks(tx))).length;
    expect(
      await callTool(tools, "task_add", { title: "Tidy room", for: "Aarav" }, ctx(maya, mayaChat)),
    ).toMatchObject({ ok: false, error: expect.stringContaining("haven't messaged Otie yet") });
    expect(await withUser(db, maya, (tx) => familyTasks(tx))).toHaveLength(before);
  });

  it("adds a task for someone after a card, tells them, and they tick it off by title", async () => {
    const ask = await callTool(
      tools,
      "task_add",
      { title: "Renew car insurance", due: "2026-11-30", for: "Ravi" },
      ctx(maya, mayaChat),
    );
    expect(ask).toMatchObject({ ok: true, data: { needs_approval: true } });
    const before = await raviMessages();
    expect(
      await callTool(
        tools,
        "approval_answer",
        {
          approval_id: ask.ok ? String((ask.data as { approval_id: string }).approval_id) : "",
          answer: "yes",
        },
        ctx(maya, mayaChat, undefined, undefined, "yes"),
      ),
    ).toMatchObject({ ok: true, data: { approved: true } });
    expect((await raviMessages()).filter((t) => !before.includes(t))).toEqual([
      '📋 Maya gave you a task: Renew car insurance (due Mon 30 Nov). Say "done" when it\'s sorted.',
    ]);
    // For yourself: no card.
    expect(
      await callTool(tools, "task_add", { title: "Buy stamps", for: "Maya" }, ctx(maya, mayaChat)),
    ).toMatchObject({ ok: true, data: { added: "Buy stamps" } });
    expect(
      await callTool(tools, "task_add", { title: "x", for: "Nobody" }, ctx(maya, mayaChat)),
    ).toMatchObject({ ok: false, error: expect.stringContaining("No one called") });
    const shown = await callTool(tools, "tasks_show", {}, ctx(ravi, raviChat));
    expect(shown).toMatchObject({ ok: true, untrusted: true });
    const data = (shown.ok ? shown.data : {}) as { tasks: Array<Record<string, unknown>> };
    expect(data.tasks.find((t) => t["title"] === "Renew car insurance")).toMatchObject({
      due: "2026-11-30",
      for: "Ravi",
      added_by: "Maya",
    });
    expect(
      await callTool(tools, "task_done", { task: "renew car insurance" }, ctx(ravi, raviChat)),
    ).toMatchObject({ ok: true, data: { done: true } });
  });

  it("lets a parent say who handles bills, never a child, and keeps it to parents", async () => {
    expect(
      await callTool(
        tools,
        "family_duty_set",
        { area: "bills", person: "Aarav" },
        ctx(maya, mayaChat),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("No grown-up called") });
    expect(
      await callTool(
        tools,
        "family_duty_set",
        { area: "bills", person: "Ravi" },
        ctx(maya, mayaChat),
      ),
    ).toMatchObject({ ok: true, data: { handled_by: "Ravi" } });
    const shown = await callTool(tools, "tasks_show", {}, ctx(maya, mayaChat));
    expect(shown).toMatchObject({ ok: true, data: { who_handles: { bills: "Ravi" } } });
  });

  it("gives a task to someone else only after a card, and tells them in their chat", async () => {
    await callTool(
      tools,
      "task_add",
      { title: "Book the plumber", due: "2026-11-20" },
      ctx(maya, mayaChat),
    );
    const ask = await callTool(
      tools,
      "task_assign",
      { task: "Book the plumber", to: "Ravi" },
      ctx(maya, mayaChat),
    );
    expect(ask).toMatchObject({ ok: true, data: { needs_approval: true } });
    const id = ask.ok ? String((ask.data as { approval_id: string }).approval_id) : "";
    const [card] = await withUser(db, maya, (tx) =>
      tx
        .select()
        .from(schema.outboxMessages)
        .where(eq(schema.outboxMessages.idempotencyKey, `approval:${id}`)),
    );
    expect((card?.payload as { text?: string } | undefined)?.text).toContain(
      "📋 Give “Book the plumber” (due Fri 20 Nov) to Ravi and tell them in their chat?",
    );
    // A clean turn's card from a tool whose output is the family's own: Otie's words (OT-062).
    expect((card?.payload as { untrusted?: string } | undefined)?.untrusted).toBeUndefined();
    const raviBefore = await raviMessages();
    const yes = await callTool(
      tools,
      "approval_answer",
      { approval_id: id, answer: "yes" },
      ctx(maya, mayaChat, undefined, undefined, "yes"),
    );
    expect(yes).toMatchObject({ ok: true, data: { approved: true } });
    const told = (await raviMessages()).filter((t) => !raviBefore.includes(t));
    expect(told).toEqual([
      '📋 Maya gave you a task: Book the plumber (due Fri 20 Nov). Say "done" when it\'s sorted.',
    ]);
    const shown = await callTool(tools, "tasks_show", {}, ctx(ravi, raviChat));
    const tasks = (shown.ok ? shown.data : {}) as { tasks: Array<Record<string, unknown>> };
    expect(tasks.tasks.find((t) => t["title"] === "Book the plumber")).toMatchObject({
      for: "Ravi",
    });
    // Taking it back yourself needs no card and messages nobody.
    expect(
      await callTool(
        tools,
        "task_assign",
        { task: "Book the plumber", to: "Maya" },
        ctx(maya, mayaChat),
      ),
    ).toMatchObject({ ok: true, data: { for: "Maya", told: false } });
  });

  it("turns the person's own alerts off and on", async () => {
    expect(
      await callTool(tools, "mail_alerts_setting", { on: false }, ctx(ravi, raviChat)),
    ).toMatchObject({ ok: true, data: { mail_alerts: "off" } });
    expect(await callTool(tools, "tasks_show", {}, ctx(ravi, raviChat))).toMatchObject({
      ok: true,
      data: { mail_alerts: "off" },
    });
    await callTool(tools, "mail_alerts_setting", { on: true }, ctx(ravi, raviChat));
  });

  it("keeps the areas in step with the database", async () => {
    expect([...ALERT_AREAS]).toEqual([...schema.TASK_AREAS]);
  });
});
