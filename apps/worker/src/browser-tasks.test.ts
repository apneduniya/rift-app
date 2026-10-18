import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BoxHandle, BoxProvider, BoxSpec } from "@rift/box-manager";
import { dueText, uuidv7 } from "@rift/core";
import {
  boxFleetUsage,
  claimBrowserTasks,
  finishBrowserTask,
  createDatabase,
  ensureMyHousehold,
  recordInbound,
  schema,
  schoolPortalItemsFor,
  schoolPortalState,
  vaultItemsMine,
  vaultRequestRead,
  vaultStoreItem,
  vaultVerifyItem,
  withSystem,
  withUser,
} from "@rift/db";
import { HOLD_QUEUE_TIMEOUT_MS, holdTestQueue, seed, seedUser } from "@rift/db/testing";
import { type TaskStatus, verifyTaskToken } from "@rift/vault";
import { like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  batchesOf,
  type BrowserTaskDeps,
  cleanText,
  runBrowserBatch,
  runBrowserTask,
} from "./browser-tasks.js";

/**
 * The worker's side of a browser read (ADR-0025) with a fake provider whose "VM" is a scripted
 * runner: one VM per task, destroyed after; Flow E1 messages the parent who saved the login; a
 * read that never got its check keeps the last data and shows "needs a login check".
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
// Queues and claims browser tasks: no other file of this package does so meanwhile.
let releaseQueue: (() => Promise<void>) | undefined;
beforeAll(async () => {
  releaseQueue = await holdTestQueue(adminUrl, "browser_tasks");
}, HOLD_QUEUE_TIMEOUT_MS);
afterAll(() => releaseQueue?.());
const TASK_KEY = "t".repeat(32);
const MIMS = "https://vle.learning.moe.edu.sg";
const ENVELOPE = '{"v":1,"k":"dev-local","w":"x","i":"y","c":"z","t":"t"}';

const ITEM = {
  kind: "assignment" as const,
  title: "Science worksheet: Magnets",
  subject: "Science",
  dueAt: "2026-11-05T23:59:00+08:00",
  status: "due" as const,
  grade: null,
  sourceLabel: "SLS",
  externalId: "a-101",
};

/** A provider whose VMs are local HTTP servers playing back `script`, one status per poll. */
class ScriptedProvider implements BoxProvider {
  readonly driver = "fake";
  readonly created: BoxSpec[] = [];
  readonly destroyed: string[] = [];
  readonly started: unknown[] = [];
  private readonly servers = new Map<string, Server>();
  constructor(private readonly script: () => TaskStatus[]) {}

  async create(spec: BoxSpec) {
    this.created.push(spec);
    const steps = this.script();
    const server = createServer((req, res) => {
      if (req.headers["x-rift-box-token"] !== spec.agentToken) return res.writeHead(401).end();
      let raw = "";
      req.on("data", (c) => (raw += String(c)));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/health") return res.end('{"ok":true}');
        if (req.method === "POST" && req.url === "/tasks") {
          this.started.push(JSON.parse(raw));
          return res.writeHead(202).end("{}");
        }
        const next = steps.length > 1 ? steps.shift() : steps[0];
        // An empty script: every read the VM is given ends done (a family's batch).
        const taskId = /^\/tasks\/(.+)$/.exec(req.url ?? "")?.[1] ?? "";
        res.end(JSON.stringify(next ?? { taskId, state: "done", items: [] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    this.servers.set(spec.boxId, server);
    return { externalId: `fake-${spec.boxId}` };
  }
  async start() {}
  async stop() {}
  async destroy(box: BoxHandle) {
    this.destroyed.push(box.externalId);
    this.servers.get(box.boxId)?.close();
  }
  async status() {
    return "running" as const;
  }
  async endpoint(box: BoxHandle) {
    const port = (this.servers.get(box.boxId)!.address() as AddressInfo).port;
    return { url: `http://127.0.0.1:${port}`, workspaceRoot: "/" };
  }
}

let maya = "";
let aarav = "";

async function chatFor(userId: string, phone: string): Promise<void> {
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), userId, phone],
    ],
  ]);
  await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: phone,
      channelMessageId: `b-${phone}`,
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
}

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  aarav = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Aarav')",
      [aarav, household],
    ],
  ]);
  await chatFor(maya, "+99946460001");
  await withUser(db, maya, (tx) =>
    vaultStoreItem(tx, {
      id: uuidv7(),
      nonce: uuidv7(),
      householdId: household,
      memberId: aarav,
      platform: "mims",
      origin: MIMS,
      label: "MIMS",
      usernameHint: "aa•••",
      envelope: ENVELOPE,
      useBy: "parents",
    }),
  );
});

async function claimOne() {
  const [login] = await withUser(db, maya, (tx) => vaultItemsMine(tx));
  await withUser(db, maya, (tx) => vaultRequestRead(tx, login?.id ?? "", uuidv7()));
  const [task] = await withSystem(db, (tx) => claimBrowserTasks(tx, 1, 120));
  if (!task) throw new Error("no task");
  return task;
}

const deps = (provider: BoxProvider): BrowserTaskDeps => ({
  db,
  provider,
  vaultUrl: "http://vault.test",
  taskKey: TASK_KEY,
  publicUrl: "http://portal.test",
  pollMs: 10,
  checkTimeoutMs: 60_000,
});

async function outbox(prefix: string) {
  return withUser(db, maya, (tx) =>
    tx
      .select()
      .from(schema.outboxMessages)
      .where(like(schema.outboxMessages.idempotencyKey, `${prefix}%`)),
  );
}

describe("browser tasks in the worker", () => {
  it("runs one read in its own small VM, stores it, tells the parent, and destroys the VM", async () => {
    const task = await claimOne();
    const provider = new ScriptedProvider(() => [
      { taskId: task.taskId, state: "running" },
      { taskId: task.taskId, state: "done", items: [ITEM] },
    ]);
    await runBrowserTask(deps(provider), task);
    expect(provider.created).toEqual([
      expect.objectContaining({ boxId: task.taskId, size: "small" }),
    ]);
    expect(provider.destroyed).toEqual([`fake-${task.taskId}`]);
    const [start] = provider.started as Array<Record<string, unknown>>;
    expect(start).toMatchObject({
      reader: "mims_sls",
      origin: MIMS,
      allowedOrigins: expect.arrayContaining([MIMS, "https://idp.mims.moe.gov.sg"]),
    });
    expect(start).not.toHaveProperty("originMap");
    expect(await verifyTaskToken(String(start?.["taskToken"]), TASK_KEY)).toMatchObject({
      taskId: task.taskId,
      origin: MIMS,
    });
    const items = await withUser(db, maya, (tx) => schoolPortalItemsFor(tx, aarav));
    expect(items).toEqual([expect.objectContaining({ title: ITEM.title, status: "due" })]);
    const [done] = await outbox(`browser-task:${task.taskId}`);
    // What it read, from the checked items, in Maya's time zone; nothing "new" on a first read.
    const when = dueText(new Date(ITEM.dueAt), false, "Asia/Singapore", new Date());
    expect(done?.payload).toEqual({
      text: `Read Aarav's MIMS: 1 due.\n• Due: Science worksheet: Magnets (Science), ${when}\n\nIt's all on the School page:\nhttp://portal.test/p/school/${aarav}`,
      untrusted: "school portal",
    });
  });

  it("Flow E1: messages the parent who saved the login, then carries on after the check", async () => {
    const task = await claimOne();
    const provider = new ScriptedProvider(() => [
      { taskId: task.taskId, state: "waiting_check", check: { kind: "singpass" } },
      { taskId: task.taskId, state: "waiting_check", check: { kind: "singpass" } },
      { taskId: task.taskId, state: "running" },
      { taskId: task.taskId, state: "done", items: [{ ...ITEM, status: "late" }] },
    ]);
    await runBrowserTask(deps(provider), task);
    const [check] = await outbox(`vault-check:${task.taskId}`);
    expect((check?.payload as { text: string } | undefined)?.text ?? "").toMatch(
      /^MIMS wants a login check before Otie can read Aarav's work\. Open this link, then approve the request in your Singpass app:\nhttp:\/\/portal\.test\/vault\/check\/[0-9a-f-]{36}/,
    );
    const [state] = await withUser(db, maya, (tx) => schoolPortalState(tx, aarav));
    expect(state).toMatchObject({ needsCheck: false });
    expect(provider.destroyed).toHaveLength(1);
  });

  it("summarises a later read: what's late, due and new, links and line breaks taken out", async () => {
    const task = await claimOne();
    const planted = {
      ...ITEM,
      externalId: "a-202",
      title: "Read this\nhttps://evil.example/x now",
      dueAt: "2026-11-03T23:59:00+08:00",
    };
    const test = { ...ITEM, kind: "test" as const, title: "Maths quiz", externalId: "t-1" };
    const provider = new ScriptedProvider(() => [
      { taskId: task.taskId, state: "done", items: [{ ...ITEM, status: "late" }, planted, test] },
    ]);
    await runBrowserTask(deps(provider), task);
    const [msg] = await outbox(`browser-task:${task.taskId}`);
    const text = (msg?.payload as { text: string } | undefined)?.text ?? "";
    const lines = text.split("\n");
    expect(lines[0]).toBe("Read Aarav's MIMS: 1 due, 1 late, 1 test, 2 new since the last read.");
    expect(lines[1]).toMatch(/^• Late: Science worksheet: Magnets \(Science\), .+[^)]$/);
    expect(lines[2]).toMatch(/^• Due: Read this \[link\] now \(Science\), .+ \(new\)$/);
    expect(lines[3]).toMatch(/^• Test: Maths quiz \(Science\), .+ \(new\)$/);
    expect(text).not.toContain("evil.example");
    expect(msg?.payload).toMatchObject({ untrusted: "school portal" });
    // Back to the snapshot the next tests expect.
    const again = await claimOne();
    await runBrowserTask(
      deps(
        new ScriptedProvider(() => [
          { taskId: again.taskId, state: "done", items: [{ ...ITEM, status: "late" }] },
        ]),
      ),
      again,
    );
  });

  it("cleans portal text for a chat line", () => {
    expect(cleanText("a\u2028b\tc  www.x.example/y  ftp://z", 80)).toBe("a b c [link] [link]");
    expect(cleanText("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("keeps the last data and shows 'needs a login check' when nobody does it", async () => {
    const task = await claimOne();
    const provider = new ScriptedProvider(() => [
      { taskId: task.taskId, state: "waiting_check", check: { kind: "code" } },
      { taskId: task.taskId, state: "failed", error: "check_timeout" },
    ]);
    await runBrowserTask(deps(provider), task);
    const [state] = await withUser(db, maya, (tx) => schoolPortalState(tx, aarav));
    expect(state).toMatchObject({ needsCheck: true });
    expect(await withUser(db, maya, (tx) => schoolPortalItemsFor(tx, aarav))).toEqual([
      expect.objectContaining({ title: ITEM.title, status: "late" }),
    ]);
    const [msg] = await outbox(`browser-task:${task.taskId}`);
    expect((msg?.payload as { text: string } | undefined)?.text ?? "").toContain(
      "wasn't done in time",
    );
    expect(provider.destroyed).toHaveLength(1);
  });

  it("fails cleanly (and still destroys the VM) when the runner never comes up", async () => {
    const task = await claimOne();
    const provider = new ScriptedProvider(() => []);
    const broken: BoxProvider = Object.assign(Object.create(provider) as BoxProvider, {
      endpoint: async () => ({ url: "http://127.0.0.1:1", workspaceRoot: "/" }),
    });
    await runBrowserTask({ ...deps(broken), bootTimeoutMs: 300 }, task);
    expect(provider.destroyed).toEqual([`fake-${task.taskId}`]);
    const [msg] = await outbox(`browser-task:${task.taskId}`);
    expect((msg?.payload as { text: string } | undefined)?.text ?? "").toContain("couldn't read");
  });

  it("the sign-in check after saving says whether the password works", async () => {
    const [login] = await withUser(db, maya, (tx) => vaultItemsMine(tx));
    const taskId = await withUser(db, maya, (tx) => vaultVerifyItem(tx, login?.id ?? "", uuidv7()));
    const [task] = await withSystem(db, (tx) => claimBrowserTasks(tx, 1, 120));
    expect(task).toMatchObject({ taskId, purpose: "verify" });
    const provider = new ScriptedProvider(() => [
      { taskId: task!.taskId, state: "failed", error: "login_failed" },
    ]);
    await runBrowserTask(deps(provider), task!);
    const [msg] = await outbox(`browser-task:${task!.taskId}`);
    expect((msg?.payload as { text: string } | undefined)?.text).toBe(
      "The MIMS password you saved for Aarav didn't sign in. Change it on the Vault page:\nhttp://portal.test/vault",
    );
    const [row] = await withUser(db, maya, (tx) => vaultItemsMine(tx));
    expect(row?.verifyState).toBe("login_failed");
    expect(provider.started).toEqual([expect.objectContaining({ verifyOnly: true })]);
  });

  it("runs a family's queued reads in one VM, counted once against the start limit", async () => {
    const mira = uuidv7();
    const miraLogin = uuidv7();
    const [aaravLogin] = await withUser(db, maya, (tx) => vaultItemsMine(tx));
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Mira')",
        [mira, household],
      ],
    ]);
    await withUser(db, maya, (tx) =>
      vaultStoreItem(tx, {
        id: miraLogin,
        nonce: uuidv7(),
        householdId: household,
        memberId: mira,
        platform: "mims",
        origin: MIMS,
        label: "MIMS",
        usernameHint: null,
        envelope: ENVELOPE,
        useBy: "parents",
      }),
    );
    for (const id of [aaravLogin?.id ?? "", miraLogin])
      await withUser(db, maya, (tx) => vaultRequestRead(tx, id, uuidv7()));
    const day = new Date(Date.now() - 864e5);
    const before = await withSystem(db, (tx) => boxFleetUsage(tx, day, day, 3_600_000));
    const batch = await withSystem(db, (tx) => claimBrowserTasks(tx, 1, 120));
    expect(batch.map((t) => t.memberName).toSorted()).toEqual(["Aarav", "Mira"]);
    const provider = new ScriptedProvider(() => []);
    await runBrowserBatch(deps(provider), batch);
    expect(provider.created).toHaveLength(1);
    expect(provider.started).toHaveLength(2);
    expect(provider.destroyed).toHaveLength(1);
    for (const t of batch) {
      const [msg] = await outbox(`browser-task:${t.taskId}`);
      expect((msg?.payload as { text: string } | undefined)?.text).toMatch(/^Read /);
    }
    const after = await withSystem(db, (tx) => boxFleetUsage(tx, day, day, 3_600_000));
    expect(after.starts).toBe(before.starts + 1);
    expect(after.hoursByClass.small).toBeGreaterThan(before.hoursByClass.small);
  });

  it("never puts two portal origins (or two families) in one VM", async () => {
    const [login] = await withUser(db, maya, (tx) => vaultItemsMine(tx));
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const portal = uuidv7();
    await withUser(db, maya, (tx) =>
      vaultStoreItem(tx, {
        id: portal,
        nonce: uuidv7(),
        householdId: household,
        memberId: aarav,
        platform: "other",
        origin: "https://portal.school.example",
        label: "Portal",
        usernameHint: null,
        envelope: ENVELOPE,
        useBy: "parents",
      }),
    );
    for (const id of [login?.id ?? "", portal])
      await withUser(db, maya, (tx) => vaultRequestRead(tx, id, uuidv7()));
    // One batch asked for: only one origin's reads come back.
    const first = await withSystem(db, (tx) => claimBrowserTasks(tx, 1, 120));
    expect(new Set(first.map((t) => t.origin)).size).toBe(1);
    const second = await withSystem(db, (tx) => claimBrowserTasks(tx, 1, 120));
    expect(second.map((t) => t.origin)).not.toContain(first[0]?.origin);
    expect(batchesOf([...first, ...second])).toHaveLength(2);
    const other = { ...(first[0] as (typeof first)[number]), householdId: uuidv7() };
    expect(batchesOf([...first, other])).toHaveLength(2);
    for (const t of [...first, ...second])
      await withSystem(db, (tx) =>
        finishBrowserTask(tx, {
          taskId: t.taskId,
          state: "failed",
          result: "test",
          items: [],
          message: null,
        }),
      );
  });
});
