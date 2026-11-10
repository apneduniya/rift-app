import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { BoxEndpoint, Boxes } from "@rift/box-manager";
import { uuidv7, verifyConnectLink } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  fileMailAlert,
  type MailAlertMessage,
  noteMailAlerts,
  recordInbound,
  schema,
  setFamilyDuty,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { verifyServiceToken, verifyTurnToken } from "@rift/tools";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  type AlertOutcome,
  alertMessage,
  deliverMailAlerts,
  finishMailAlertRun,
  mailAlertFolderId,
  prepareMailAlerts,
  quietUntil,
  readAndAlert,
  signedOutInBackground,
  skipCheck,
  unscopedInBackground,
} from "./mail-alerts.js";
import { configureWorker } from "./turn.js";
import { configureWeekSweep } from "./week-sweep.js";

/**
 * A mail alert run with a fake toolhost job and a fake box (ADR-0034): the box gets one tool, its
 * own folder and a tainted mail_alerts token; the "model" files two alerts; code then writes one
 * message per person from the template, to the person who handles bills, and the owner's own with
 * the mail's link. Fictional people only.
 */
const KEY = "test-only-turn-token-key-0123456789";
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));

const turns: Array<Record<string, unknown>> = [];
let maya = "";
let ravi = "";
let serve: Array<{ id: string; subject: string }> = [];
let waitInstead = false;
let unscopedInstead: Array<{ id: string; toolkit: string }> | null = null;

/** The box: the "model" files alerts for the run's mail, as mail_alert would. */
const box = createServer((req: IncomingMessage, res) => {
  let body = "";
  req.on("data", (c: Buffer) => (body += c.toString()));
  req.on("end", () => {
    void (async () => {
      const r = JSON.parse(body) as Record<string, unknown>;
      turns.push(r);
      const turnId = String(r["turnId"]);
      await withUser(db, maya, async (tx) => {
        await fileMailAlert(tx, turnId, "m1", {
          area: "bills",
          title: "Pay SP Group electricity bill",
          due: "2026-11-14",
          amount: 182.4,
          currency: "SGD",
        });
        await fileMailAlert(tx, turnId, "m2", { area: "work", title: "Send the Q4 deck" });
      });
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.end(
        `${JSON.stringify({ type: "result", turnId, subtype: "success", isError: false })}\n`,
      );
    })();
  });
});

/** The toolhost's /jobs: notes the mail for the run (as the person) and returns it. */
const jobs = createServer((req, res) => {
  void (async () => {
    const job = await verifyServiceToken(
      /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "",
      KEY,
    );
    if (job.job !== "mail_alerts") return void res.writeHead(400).end();
    if (unscopedInstead)
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ mails: [], waiting: 0, reconnect: unscopedInstead }));
    if (waitInstead)
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ mails: [], waiting: serve.length }));
    const noted = await withUser(db, job.userId, (tx) =>
      noteMailAlerts(
        tx,
        job.turnId,
        serve.map((m, n) => ({
          toolkit: "gmail" as const,
          account: n === 0 ? "maya@example.com" : "maya@work.example.org",
          messageId: m.id,
          shared: n === 0,
          link: `https://mail.google.com/mail/#all/${m.id}`,
          receivedAt: new Date(),
        })),
        10,
        true,
      ),
    );
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        waiting: 0,
        mails: noted.map((m, n) => ({
          ref: m.ref,
          from: "SP Group <bills@spgroup.example>",
          subject: serve[n]?.subject,
          received: null,
          mailbox: n === 0 ? "shared" : "private",
          body: "Amount due SGD 182.40 by 14 Nov",
        })),
      }),
    );
  })();
});

let endpoint: BoxEndpoint;
const boxes: Boxes = {
  forSignIn: async () => endpoint,
  forTurn: async (userId) => ({ endpoint, account: userId }),
  release: async () => undefined,
  sweep: async () => ({ stopped: 0, woken: 0, failed: 0, destroyed: 0 }),
  removeSignIns: async () => 0,
};

async function chatFor(user: string, phone: string) {
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), user, phone],
    ],
  ]);
  await withSystem(db, (tx) =>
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
}

const worker = (over: { devProvider?: "claude" } = { devProvider: "claude" }) => ({
  db,
  turnTokenKey: KEY,
  toolhostUrl: "http://127.0.0.1:4700/mcp",
  boxes,
  maxTurns: 8,
  wallClockMs: 60_000,
  ...over,
});

beforeAll(async () => {
  await new Promise<void>((r) => box.listen(0, r));
  await new Promise<void>((r) => jobs.listen(0, r));
  endpoint = {
    boxId: null,
    url: `http://127.0.0.1:${(box.address() as AddressInfo).port}`,
    token: "test-only-box-agent-token-0123",
    workspaceRoot: "/workspace",
  };
  maya = await seedUser(adminUrl, "Maya Chauhan");
  ravi = await seedUser(adminUrl, "Ravi Chauhan");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'co_admin')",
      [uuidv7(), household, ravi],
    ],
  ]);
  await chatFor(maya, "+99922220142");
  await chatFor(ravi, "+99922220143");
  await withUser(db, maya, (tx) => setFamilyDuty(tx, "bills", ravi));
  configureWorker(worker());
  configureWeekSweep({
    db,
    jobsUrl: `http://127.0.0.1:${(jobs.address() as AddressInfo).port}/jobs`,
    key: KEY,
  });
});

afterAll(async () => {
  await new Promise<void>((r) => box.close(() => r()));
  await new Promise<void>((r) => jobs.close(() => r()));
  await pool.end();
});

const outbox = (user: string) =>
  withUser(db, user, (tx) =>
    tx
      .select({
        payload: schema.outboxMessages.payload,
        key: schema.outboxMessages.idempotencyKey,
        deliverAfter: schema.outboxMessages.deliverAfter,
      })
      .from(schema.outboxMessages)
      .where(eq(schema.outboxMessages.userId, user)),
  );

const watch = { userId: "", startedAt: new Date(Date.now() - 3_600_000), boxAwake: false };

describe("mail alert run (ADR-0034)", () => {
  it("runs one tool in its own folder, then tells the person who handles bills and the owner", async () => {
    turns.length = 0;
    serve = [
      { id: `g-${uuidv7()}`, subject: "Your SP Group bill" },
      { id: `g-${uuidv7()}`, subject: "Q4 deck by Friday" },
    ];
    const p = await prepareMailAlerts(maya);
    if (!p) throw new Error("not prepared");
    const outcome = await readAndAlert({ ...watch, userId: maya }, p);
    expect(outcome).toMatchObject({ status: "success", mails: 2 });
    const t = turns[0] ?? {};
    expect(t["allowedTools"]).toEqual(["mcp__rift__mail_alert"]);
    expect(String(t["cwd"])).toBe(`/workspace/members/${mailAlertFolderId(maya)}`);
    expect(String(t["prompt"])).toContain('<untrusted source="email m1"');
    expect(String(t["prompt"])).toContain('mailbox="private"');
    const claims = await verifyTurnToken((t["mcp"] as { turnToken: string }).turnToken, KEY);
    expect(claims).toMatchObject({ run: { kind: "mail_alerts" }, tainted: true });
    await finishMailAlertRun(maya, p, outcome);
    expect(await deliverMailAlerts(p.turnId, new Date("2026-11-02T04:00:00Z"))).toBe(2);

    const [toRavi] = await outbox(ravi);
    expect((toRavi?.payload as { text: string } | undefined)?.text).toBe(
      [
        "📬 From Maya's mail, for you:",
        "• 💳 Bill: Pay SP Group electricity bill · SGD 182.40 · due Sat 14 Nov",
        "Added to the family's tasks. Say \"done\" when it's sorted.",
      ].join("\n"),
    );
    const [toMaya] = await outbox(maya);
    expect((toMaya?.payload as { text: string } | undefined)?.text).toBe(
      [
        "📬 New in your mail:",
        "• 💼 Work: Send the Q4 deck",
        `  https://mail.google.com/mail/#all/${serve[1]?.id}`,
        "Added to your tasks.",
      ].join("\n"),
    );
    // Once: delivering again queues nothing new.
    expect(await deliverMailAlerts(p.turnId)).toBe(0);
  });

  it("makes no turn and no box call while the mail waits", async () => {
    turns.length = 0;
    waitInstead = true;
    try {
      const p = await prepareMailAlerts(maya);
      if (!p) throw new Error("not prepared");
      expect(await readAndAlert({ ...watch, userId: maya }, p)).toMatchObject({
        mails: 0,
        waiting: 2,
      });
      expect(turns).toEqual([]);
      const rows = await withUser(db, maya, (tx) =>
        tx.select().from(schema.turns).where(eq(schema.turns.id, p.turnId)),
      );
      expect(rows).toEqual([]);
    } finally {
      waitInstead = false;
    }
  });

  // OT-052: a signed-out plan kept every 5-minute check waking the box, and nobody was told.
  it("marks the plan signed out on auth_required, so the next check stops before the box, and says so once", async () => {
    const owner = await seedUser(adminUrl, "Asha Rao");
    const household = await withUser(db, owner, (tx) => ensureMyHousehold(tx));
    await chatFor(owner, "+99922220144");
    await seed(adminUrl, [
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household, signed_in_at) values ($1, $2, $3, 'claude', 'connected', true, now())",
        [uuidv7(), owner, household],
      ],
    ]);
    const signedOut: AlertOutcome = {
      status: "error",
      errorCode: "auth_required",
      toolCalls: [],
      timings: {},
      mails: 1,
      waiting: 0,
    };
    for (let run = 0; run < 2; run += 1) {
      const p = await prepareMailAlerts(owner);
      if (!p) break;
      await withUser(db, owner, (tx) =>
        tx.insert(schema.turns).values({
          id: p.turnId,
          userId: owner,
          conversationId: p.conversationId,
          provider: p.provider,
          status: "dispatched",
        }),
      );
      await finishMailAlertRun(owner, p, signedOut);
    }
    const [plan] = await withUser(db, owner, (tx) =>
      tx
        .select({ status: schema.aiPlans.status })
        .from(schema.aiPlans)
        .where(eq(schema.aiPlans.ownerUserId, owner)),
    );
    expect(plan?.status).toBe("signed_out");
    const notes = (await outbox(owner)).filter((m) => !m.key.startsWith("mail-alert:"));
    expect(notes).toHaveLength(1);
    expect(notes[0]?.key).toMatch(/^plan-signed-out:/);
    expect((notes[0]?.payload as { text: string } | undefined)?.text).toBe(
      "I've been signed out of your AI account, so I've paused the background work that runs on it, like checking your mail. Sign in to it again in Otie's settings.",
    );

    // The third check: no own plan connected, so no run and no box (devProvider is local only).
    configureWorker(worker({}));
    try {
      expect(await prepareMailAlerts(owner)).toBeNull();
    } finally {
      configureWorker(worker());
    }
  });

  it("points to Settings, which doesn't expire, whether the message goes now or waits for quiet hours", async () => {
    // Review bot on #54: a signed link expires while a message waits (quiet hours, an outage), and
    // "message me for a link" fails when a shared plan still answers. Settings works for both.
    configureWorker({
      ...worker(),
      reconnect: {
        baseUrl: "https://rift.example.com",
        key: "test-only-connect-link-key-0123456789",
      },
    });
    const night = new Date("2026-11-05T17:30:00Z"); // 01:30 in Singapore
    try {
      for (const [name, phone, quiet] of [
        ["Asha Rao", "+99922220145", false],
        ["Kiran Rao", "+99922220146", true],
      ] as const) {
        const user = await seedUser(adminUrl, name);
        const household = await withUser(db, user, (tx) => ensureMyHousehold(tx));
        await chatFor(user, phone);
        const [{ id: conversation } = { id: "" }] = await withUser(db, user, (tx) =>
          tx
            .select({ id: schema.conversations.id })
            .from(schema.conversations)
            .where(eq(schema.conversations.userId, user)),
        );
        await seed(adminUrl, [
          [
            "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, signed_in_at) values ($1, $2, $3, 'claude', 'connected', now())",
            [uuidv7(), user, household],
          ],
          [
            "update app.household_members set quiet_start = $2, quiet_end = $3 where user_id = $1",
            [user, quiet ? "22:00" : null, quiet ? "07:00" : null],
          ],
        ]);
        expect(
          await withUser(db, user, (tx) =>
            signedOutInBackground(tx, user, "claude", conversation, night),
          ),
        ).toBe(true);
        const [note] = (await outbox(user)).filter((m) => m.key.startsWith("plan-signed-out:"));
        const text = (note?.payload as { text: string } | undefined)?.text;
        expect(text).toBe(
          "I've been signed out of your AI account, so I've paused the background work that runs on it, like checking your mail. Sign in to it again in Otie's settings, it takes a minute: https://rift.example.com/settings",
        );
        expect(Boolean(note?.deliverAfter)).toBe(quiet);
      }
    } finally {
      configureWorker(worker());
    }
  });

  // OT-061: a Gmail connection without the Gmail scope was called every 6 minutes, and nobody was
  // told. The toolhost marks it and reports it once; the person gets one message with a link.
  it("tells the person once to reconnect a mailbox the toolhost found without its scope", async () => {
    configureWorker({
      ...worker(),
      reconnect: {
        baseUrl: "https://rift.example.com",
        key: "test-only-connect-link-key-0123456789",
      },
    });
    const user = await seedUser(adminUrl, "Meera Iyer");
    await withUser(db, user, (tx) => ensureMyHousehold(tx));
    await chatFor(user, "+99922220147");
    const gmailRow = (id: string) =>
      withUser(db, user, (tx) =>
        tx.insert(schema.connectedAccounts).values({
          id,
          userId: user,
          provider: "composio",
          providerAccountId: `ca_${id}`,
          externalAccountId: `ca_${id}`,
          toolkit: "gmail",
          scopes: [],
        }),
      );
    const status = async (id: string) =>
      (
        await withUser(db, user, (tx) =>
          tx
            .select({ status: schema.connectedAccounts.status })
            .from(schema.connectedAccounts)
            .where(eq(schema.connectedAccounts.id, id)),
        )
      )[0]?.status;
    const connection = uuidv7();
    await gmailRow(connection);
    turns.length = 0;
    try {
      unscopedInstead = [{ id: connection, toolkit: "gmail" }];
      const p = await prepareMailAlerts(user);
      if (!p) throw new Error("not prepared");
      const day = { ...watch, userId: user };
      expect(await readAndAlert(day, p)).toMatchObject({ mails: 0 });
      // Marked with its message, so no run reads it again.
      expect(await status(connection)).toBe("needs_reauth");
      // Reported again (a retried step, or a toolhost run racing the mark): still one message.
      await readAndAlert(day, p);
      expect(turns).toEqual([]);
      const notes = (await outbox(user)).filter((m) => m.key.startsWith("app-unscoped:"));
      expect(notes).toHaveLength(1);
      expect(notes[0]?.key).toBe(`app-unscoped:${connection}`);
      expect(notes[0]?.deliverAfter).toBeNull();
      const text = (notes[0]?.payload as { text: string } | undefined)?.text ?? "";
      expect(text).toMatch(
        /^Your Gmail connected without the permission I need, so I can't check it for new mail\. Reconnect it here and leave every box ticked on Google's screen: https:\/\/rift\.example\.com\/c\/\S+ \(the link works for 30 minutes; after that, ask me for a new one\)\.$/,
      );
      // Always a fresh sign-in, never adopting a working Gmail they also have (review bot, #82).
      const token = /\/c\/(\S+) /.exec(text)?.[1] ?? "";
      expect(
        verifyConnectLink(token, "test-only-connect-link-key-0123456789", Date.now()),
      ).toMatchObject({
        userId: user,
        app: "gmail",
        conversationId: p.conversationId,
        another: true,
      });

      // Held for quiet hours, a 30-minute link would be dead on arrival: no link, ask for one.
      await seed(adminUrl, [
        [
          "update app.household_members set quiet_start = '22:00', quiet_end = '07:00' where user_id = $1",
          [user],
        ],
      ]);
      const other = uuidv7();
      await gmailRow(other);
      await withUser(db, user, (tx) =>
        unscopedInBackground(
          tx,
          user,
          p.conversationId,
          [{ id: other, toolkit: "gmail" }],
          new Date("2026-11-05T17:30:00Z"), // 01:30 in Singapore
        ),
      );
      const [night] = (await outbox(user)).filter((m) => m.key === `app-unscoped:${other}`);
      expect(night?.deliverAfter).toBeTruthy();
      expect((night?.payload as { text: string } | undefined)?.text).toBe(
        "Your Gmail connected without the permission I need, so I can't check it for new mail. Ask me for a link to reconnect it when you're ready, and leave every box ticked on Google's screen.",
      );
    } finally {
      unscopedInstead = null;
      configureWorker(worker());
    }
  });
});

const row = (over: Partial<MailAlertMessage>): MailAlertMessage => ({
  taskId: uuidv7(),
  ownerId: "o",
  ownerName: "Maya",
  recipientId: "o",
  recipientName: "Maya",
  assigneeId: "o",
  assigneeName: "Maya",
  timeZone: "Asia/Singapore",
  quietStart: null,
  quietEnd: null,
  private: false,
  area: "bills",
  title: "Pay the bill",
  dueOn: null,
  amount: null,
  currency: null,
  link: null,
  ...over,
});

describe("the message template", () => {
  const now = new Date("2026-11-02T04:00:00Z"); // Mon 2 Nov, noon in Singapore

  it("flags what is due soon and names whose it is when it fell back to the owner", () => {
    expect(
      alertMessage(
        [
          row({ dueOn: "2026-11-02" }),
          row({ dueOn: "2026-11-03", area: "school", title: "Sign the form" }),
          row({ dueOn: "2026-10-30", area: "health", title: "Book the dentist" }),
          row({ assigneeId: "r", assigneeName: "Ravi Chauhan", area: "home", title: "Parcel" }),
        ],
        now,
      ),
    ).toBe(
      [
        "📬 New in your mail:",
        "• 💳 Bill: Pay the bill · ⚠️ due today",
        "• 🎒 School: Sign the form · ⚠️ due tomorrow",
        "• 🩺 Health: Book the dentist · ⚠️ overdue",
        "• 🏠 Home: Parcel · for Ravi",
        "Added to the family's tasks. Say \"done\" when it's sorted.",
      ].join("\n"),
    );
  });

  it("holds messages until quiet hours end, and checks nothing then unless the box is awake", () => {
    const night = new Date("2026-11-02T15:30:00Z"); // 11:30pm in Singapore
    expect(quietUntil(night, "Asia/Singapore", "22:00", "07:00")?.toISOString()).toBe(
      "2026-11-02T23:00:00.000Z",
    );
    expect(quietUntil(now, "Asia/Singapore", "22:00", "07:00")).toBeNull();
    expect(quietUntil(night, "Asia/Singapore", null, null)).toBeNull();
    const due = {
      userId: "u",
      householdId: "h",
      timeZone: "Asia/Singapore",
      quietStart: "22:00",
      quietEnd: "07:00",
      boxAwake: false,
      startedAt: now,
    };
    expect(skipCheck(due, night)).toBe(true);
    expect(skipCheck({ ...due, boxAwake: true }, night)).toBe(false);
    expect(skipCheck(due, now)).toBe(false);
  });
});
