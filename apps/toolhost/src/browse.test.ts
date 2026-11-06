import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BoxHandle, BoxProvider } from "@rift/box-manager";
import { uuidv7 } from "@rift/core";
import { createDatabase, ensureMyHousehold, withUser } from "@rift/db";
import { adminQuery, seed, seedUser } from "@rift/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { BrowserSessions } from "./browse.js";

/**
 * The toolhost's browser sessions (ADR-0033) against a fake browser runner and a fake box
 * provider: one VM per person, made on their first `open`, recorded, validated, destroyed when
 * closed or idle, and swept if a toolhost lost it.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const admin = <T>(text: string, values: unknown[]) => adminQuery<T>(adminUrl, text, values);

/** What the fake runner answers for a step; `reply` may be swapped per test. */
let reply: (step: { op: string }) => { status: number; body: unknown } = () => ({
  status: 200,
  body: {
    ok: true,
    url: "https://example.com/",
    title: "Example",
    snapshot: "- heading",
    truncated: false,
  },
});
const seen: string[] = [];
let runner: Server;
let runnerUrl = "";

beforeAll(async () => {
  runner = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += String(c)));
    req.on("end", () => {
      seen.push(`${req.method} ${req.url?.replace(/[0-9a-f-]{36}/, ":id")}`);
      res.setHeader("content-type", "application/json");
      if (req.url === "/health") return res.end('{"ok":true}');
      if (req.url?.endsWith("/steps")) {
        const r = reply(JSON.parse(raw) as { op: string });
        res.statusCode = r.status;
        return res.end(JSON.stringify(r.body));
      }
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => runner.listen(0, "127.0.0.1", r));
  runnerUrl = `http://127.0.0.1:${(runner.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => runner.close(() => r())));

function fakeProvider() {
  const created: string[] = [];
  const destroyed: string[] = [];
  const provider: BoxProvider = {
    driver: "fake",
    async create(spec) {
      created.push(spec.boxId);
      return { externalId: `vm-${spec.boxId}` };
    },
    async start() {},
    async stop() {},
    async destroy(box: BoxHandle) {
      destroyed.push(box.externalId);
    },
    async status() {
      return "running";
    },
    async endpoint() {
      return { url: runnerUrl, workspaceRoot: "/" };
    },
  } as BoxProvider;
  return { provider, created, destroyed };
}

async function parent() {
  const user = await seedUser(adminUrl, "Priya");
  await withUser(db, user, (tx) => ensureMyHousehold(tx));
  return user;
}

let sessions: BrowserSessions | null = null;
afterEach(async () => {
  await sessions?.stop();
  sessions = null;
  seen.length = 0;
});

const open = { op: "open" as const, url: "https://example.com/" };

describe("browser sessions (ADR-0033)", () => {
  it("ends the session at the next step once its owner is no longer a parent (ADR-0035)", async () => {
    const user = await parent();
    const { provider, destroyed } = fakeProvider();
    sessions = new BrowserSessions({ db, provider, sleep: async () => undefined });
    expect(await sessions.step(user, open)).toMatchObject({ ok: true });
    // Demoted to an adult mid-session (as set_member_role does it).
    await admin("update app.household_members set role = 'adult' where user_id = $1", [user]);
    expect(await sessions.step(user, { op: "snapshot" })).toEqual({
      ok: false,
      error: "not_allowed",
    });
    expect(destroyed).toHaveLength(1);
    expect(await admin("select 1 from app.browse_sessions where user_id = $1", [user])).toEqual([]);
  });

  it("makes one VM on the first open, reuses it, and destroys it on close", async () => {
    const user = await parent();
    const { provider, created, destroyed } = fakeProvider();
    sessions = new BrowserSessions({ db, provider, sleep: async () => undefined });
    expect(await sessions.step(user, { op: "snapshot" })).toEqual({
      ok: false,
      error: "no_session",
    });
    expect(created).toEqual([]);
    expect(await sessions.step(user, open)).toMatchObject({ ok: true, title: "Example" });
    expect(await sessions.step(user, { op: "snapshot" })).toMatchObject({ ok: true });
    expect(created).toHaveLength(1);
    expect(seen).toEqual([
      "GET /health",
      "POST /browse/:id",
      "POST /browse/:id/steps",
      "POST /browse/:id/steps",
    ]);
    const [row] = await admin<{ box_ref: string }>(
      "select box_ref from app.browse_sessions where id = $1",
      [created[0]],
    );
    expect(row?.box_ref).toBe(`fake:vm-${created[0]}`);
    await sessions.close(user);
    expect(destroyed).toEqual([`vm-${created[0]}`]);
    expect(await admin("select 1 from app.browse_sessions where id = $1", [created[0]])).toEqual(
      [],
    );
  });

  it("starts one VM when two opens race", async () => {
    const user = await parent();
    const { provider, created } = fakeProvider();
    sessions = new BrowserSessions({ db, provider, sleep: async () => undefined });
    await Promise.all([sessions.step(user, open), sessions.step(user, open)]);
    expect(created).toHaveLength(1);
  });

  it("refuses people who aren't parents and families over their limit, without a VM", async () => {
    const { provider, created } = fakeProvider();
    sessions = new BrowserSessions({ db, provider, dailyLimit: 1, sleep: async () => undefined });
    expect(await sessions.step(await seedUser(adminUrl, "Nobody"), open)).toMatchObject({
      ok: false,
    });
    const user = await parent();
    expect(await sessions.step(user, open)).toMatchObject({ ok: true });
    await sessions.close(user);
    expect(await sessions.step(user, open)).toEqual({ ok: false, error: "limit" });
    expect(created).toHaveLength(1);
  });

  it("treats anything the runner sends that isn't a valid result as an error", async () => {
    const user = await parent();
    const { provider } = fakeProvider();
    sessions = new BrowserSessions({ db, provider, sleep: async () => undefined });
    reply = () => ({ status: 200, body: { ok: true, url: "x", snapshot: 42 } });
    try {
      expect(await sessions.step(user, open)).toEqual({ ok: false, error: "error" });
    } finally {
      reply = () => ({
        status: 200,
        body: {
          ok: true,
          url: "https://example.com/",
          title: "Example",
          snapshot: "-",
          truncated: false,
        },
      });
    }
  });

  it("ends a session the runner no longer has", async () => {
    const user = await parent();
    const { provider, destroyed } = fakeProvider();
    sessions = new BrowserSessions({ db, provider, sleep: async () => undefined });
    expect(await sessions.step(user, open)).toMatchObject({ ok: true });
    const before = reply;
    reply = () => ({ status: 404, body: { error: "no_session" } });
    try {
      expect(await sessions.step(user, { op: "snapshot" })).toEqual({
        ok: false,
        error: "no_session",
      });
    } finally {
      reply = before;
    }
    expect(destroyed).toHaveLength(1);
  });

  it("destroys VMs another toolhost lost", async () => {
    const user = await parent();
    const id = uuidv7();
    const [m] = await admin<{ household_id: string }>(
      "select household_id from app.household_members where user_id = $1",
      [user],
    );
    const vm = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.browser_vm_starts (id, household_id, reads, purpose) values ($1, $2, 0, 'browse')",
        [vm, m?.household_id],
      ],
      [
        `insert into app.browse_sessions (id, user_id, household_id, vm_start_id, box_ref, seen_at)
         values ($1, $2, $3, $4, 'fake:vm-lost', now() - interval '10 minutes')`,
        [id, user, m?.household_id, vm],
      ],
    ]);
    const { provider, destroyed } = fakeProvider();
    sessions = new BrowserSessions({ db, provider }).start();
    await expect.poll(() => destroyed, { timeout: 5_000 }).toContain("vm-lost");
    await expect
      .poll(() => admin("select 1 from app.browse_sessions where id = $1", [id]))
      .toEqual([]);
  });
});
