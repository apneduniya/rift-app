import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { BoxEndpoint, Boxes } from "@rift/box-manager";
import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  noteSchoolMail,
  recordInbound,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { verifyServiceToken, verifyTurnToken } from "@rift/tools";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  finishSchoolMailRun,
  prepareSchoolMail,
  readAndRun,
  schoolMailFolderId,
} from "./school-mail.js";
import { configureWorker } from "./turn.js";
import { configureWeekSweep } from "./week-sweep.js";

/**
 * A school mail run with a fake toolhost job and a fake box (ADR-0024): the box gets one tool, its
 * own folder, a fresh session and a token for a tainted school_mail run; a sign-in on someone
 * else's plan is refused before any turn; no new mail means no box call; a failed run leaves the
 * emails to try again. Fictional people only.
 */
const KEY = "test-only-turn-token-key-0123456789";
const BOX_TOKEN = "test-only-box-agent-token-0123";
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));

const turns: Array<Record<string, unknown>> = [];
let boxFails = false;
const box = createServer((req: IncomingMessage, res) => {
  let body = "";
  req.on("data", (c: Buffer) => (body += c.toString()));
  req.on("end", () => {
    const r = JSON.parse(body) as Record<string, unknown>;
    turns.push(r);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.end(
      `${JSON.stringify(
        boxFails
          ? { type: "error", turnId: r["turnId"], code: "crashed" }
          : { type: "result", turnId: r["turnId"], subtype: "success", isError: false },
      )}\n`,
    );
  });
});

let mailToServe = 1;
let parent = "";
/** The toolhost's /jobs: notes the mail for the run (as the parent) and returns it. */
const jobs = createServer((req, res) => {
  void (async () => {
    const job = await verifyServiceToken(
      /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "",
      KEY,
    );
    if (job.job !== "school_mail") return void res.writeHead(400).end();
    const noted = await withUser(db, job.userId, (tx) =>
      noteSchoolMail(
        tx,
        job.turnId,
        Array.from({ length: mailToServe }, (_, n) => ({
          toolkit: "gmail" as const,
          account: "maya@example.com",
          messageId: `gc-${n}`,
          label: "Google Classroom email",
          link: null,
          receivedAt: new Date(),
        })),
        8,
      ),
    );
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        children: [{ ref: "c1", name: "Aarav", schoolLevel: null }],
        mails: noted.map((m) => ({
          ref: m.ref,
          from: "Google Classroom <no-reply@classroom.google.com>",
          subject: "Weekly summary for Aarav",
          received: null,
          label: "Google Classroom email",
          body: "Missing: Science worksheet",
        })),
      }),
    );
  })();
});

let account = "";
let released = 0;
let endpoint: BoxEndpoint;
const boxes: Boxes = {
  forSignIn: async () => endpoint,
  forTurn: async () => ({ endpoint, account }),
  release: async () => void (released += 1),
  sweep: async () => ({ stopped: 0, woken: 0, failed: 0, destroyed: 0 }),
  removeSignIns: async () => 0,
};

beforeAll(async () => {
  await new Promise<void>((r) => box.listen(0, r));
  await new Promise<void>((r) => jobs.listen(0, r));
  endpoint = {
    boxId: null,
    url: `http://127.0.0.1:${(box.address() as AddressInfo).port}`,
    token: BOX_TOKEN,
    workspaceRoot: "/workspace",
  };
  parent = await seedUser(adminUrl, "Maya Chauhan");
  account = parent;
  const household = await withUser(db, parent, (tx) => ensureMyHousehold(tx));
  const phone = "+99955550024"; // distinct from profile-scan.test.ts (same test database)
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Aarav', 'sage')",
      [uuidv7(), household],
    ],
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), parent, phone],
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
  configureWorker({
    db,
    turnTokenKey: KEY,
    toolhostUrl: "http://127.0.0.1:4700/mcp",
    boxes,
    devProvider: "claude",
    maxTurns: 8,
    wallClockMs: 60_000,
  });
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

async function seen(): Promise<Array<{ message_id: string; status: string }>> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (
      await c.query(
        "select message_id, status from app.school_mail_seen where user_id = $1 order by message_id",
        [parent],
      )
    ).rows as Array<{ message_id: string; status: string }>;
  } finally {
    await c.end();
  }
}

const turnStatus = async (turnId: string) =>
  withUser(db, parent, async (tx) => {
    const [t] = await tx
      .select({ status: schema.turns.status })
      .from(schema.turns)
      .where(eq(schema.turns.id, turnId));
    return t?.status;
  });

async function run() {
  const p = await prepareSchoolMail(parent);
  if (!p) throw new Error("not prepared");
  const outcome = await readAndRun(parent, p);
  await finishSchoolMailRun(parent, p, outcome);
  return { p, outcome };
}

describe("school mail run (ADR-0024)", () => {
  it("sends the box one tool, its own folder, no session and a tainted school_mail token", async () => {
    turns.length = 0;
    boxFails = true;
    const first = await run();
    expect(first.outcome).toMatchObject({ status: "error", mails: 1 });
    expect(turns).toHaveLength(1);
    const t = turns[0] ?? {};
    expect(t["allowedTools"]).toEqual(["mcp__rift__school_mail_items"]);
    expect(String(t["cwd"])).toBe(`/workspace/members/${schoolMailFolderId(parent)}`);
    // Its own folder, named as the box helper accepts (a UUID), never the parent's own.
    expect(schoolMailFolderId(parent)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(schoolMailFolderId(parent)).not.toBe(parent);
    expect(t["resumeId"]).toBeUndefined();
    expect(String(t["prompt"])).toContain('<untrusted source="email m1"');
    const token = (t["mcp"] as { turnToken: string }).turnToken;
    const claims = await verifyTurnToken(token, KEY);
    expect(claims).toMatchObject({ run: { kind: "school_mail" }, tainted: true });
    // A failed run leaves the email to be read again.
    expect(await seen()).toEqual([{ message_id: "gc-0", status: "pending" }]);
    expect(await turnStatus(first.p.turnId)).toBe("failed");

    boxFails = false;
    const second = await run();
    expect(second.outcome).toMatchObject({ status: "success", mails: 1 });
    expect(await seen()).toEqual([{ message_id: "gc-0", status: "done" }]);
    expect(await turnStatus(second.p.turnId)).toBe("completed");
  });

  it("makes no box call when there is no new school mail", async () => {
    turns.length = 0;
    const { p, outcome } = await run();
    expect(outcome).toMatchObject({ status: "success", mails: 0 });
    expect(turns).toEqual([]);
    expect(await turnStatus(p.turnId)).toBe("completed");
  });

  it("never runs on a plan someone else shares", async () => {
    turns.length = 0;
    mailToServe = 2;
    account = uuidv7();
    const before = released;
    const { outcome } = await run();
    expect(outcome).toMatchObject({ status: "error", errorCode: "not_own_plan" });
    expect(turns).toEqual([]);
    expect(released).toBe(before + 1);
    expect((await seen()).find((s) => s.message_id === "gc-1")?.status).toBe("pending");
    account = parent;
  });

  // OT-052: a signed-out plan is marked, and the parent hears it once, not once per run.
  it("marks the parent's plan signed out on auth_required and says so once", async () => {
    const household = await withUser(db, parent, (tx) => ensureMyHousehold(tx));
    await seed(adminUrl, [
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household, signed_in_at) values ($1, $2, $3, 'claude', 'connected', true, now())",
        [uuidv7(), parent, household],
      ],
    ]);
    for (let n = 0; n < 2; n += 1) {
      const p = await prepareSchoolMail(parent);
      if (!p) throw new Error("not prepared");
      await finishSchoolMailRun(parent, p, {
        status: "error",
        errorCode: "auth_required",
        toolCalls: [],
        timings: {},
        mails: 1,
      });
    }
    const plans = await withUser(db, parent, (tx) =>
      tx
        .select({ status: schema.aiPlans.status })
        .from(schema.aiPlans)
        .where(eq(schema.aiPlans.ownerUserId, parent)),
    );
    expect(plans).toEqual([{ status: "signed_out" }]);
    const notes = await withUser(db, parent, (tx) =>
      tx
        .select({ key: schema.outboxMessages.idempotencyKey })
        .from(schema.outboxMessages)
        .where(eq(schema.outboxMessages.userId, parent)),
    );
    expect(notes.filter((m) => m.key.startsWith("plan-signed-out:"))).toHaveLength(1);
  });
});
