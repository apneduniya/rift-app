import type { AddressInfo } from "node:net";
import { uuidv7 } from "@rift/core";
import { DevKeyProvider } from "@rift/crypto";
import {
  claimBrowserTasks,
  createDatabase,
  ensureMyHousehold,
  openBrowserCheck,
  vaultItemsMine,
  vaultRequestRead,
  vaultSetPaused,
  withSystem,
  withUser,
} from "@rift/db";
import { HOLD_QUEUE_TIMEOUT_MS, holdTestQueue, seed, seedUser } from "@rift/db/testing";
import { type FormClaims, signCheckToken, signFormToken, signTaskToken } from "@rift/vault";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createVaultService } from "./server.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
const FORM_KEY = "f".repeat(32);
const TASK_KEY = "t".repeat(32);
const PORTAL = "http://portal.test:3000";
const MIMS = "https://vle.learning.moe.edu.sg";
/** A canary: it must never appear in clear anywhere but the fill response. */
const CANARY = "Canary-Pw-7731!";
const lines: string[] = [];

const server = createVaultService({
  db,
  keys: new DevKeyProvider(new Uint8Array(32).fill(3)),
  formKey: FORM_KEY,
  taskKey: TASK_KEY,
  portalUrl: PORTAL,
  log: (l) => lines.push(l),
});
let base = "";
// Claims browser tasks: no other file of this package does so meanwhile.
let releaseQueue: (() => Promise<void>) | undefined;
beforeAll(async () => {
  releaseQueue = await holdTestQueue(adminUrl, "browser_tasks");
}, HOLD_QUEUE_TIMEOUT_MS);
afterAll(() => releaseQueue?.());
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await pool.end();
});

async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const aarav = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Aarav')",
      [aarav, household],
    ],
  ]);
  return { maya, household, aarav };
}

const claimsFor = (f: Awaited<ReturnType<typeof family>>): FormClaims => ({
  userId: f.maya,
  householdId: f.household,
  memberId: f.aarav,
  platform: "mims",
  origin: MIMS,
  label: "MIMS",
  itemId: uuidv7(),
  nonce: uuidv7(),
  useBy: "parents",
  returnTo: "/start/school",
});

async function post(token: string, fields: Record<string, string>, origin = PORTAL) {
  return fetch(`${base}/logins`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", origin },
    body: new URLSearchParams({ token, ...fields }).toString(),
  });
}

async function fill(taskToken: string, origin = MIMS) {
  const r = await fetch(`${base}/fill`, {
    method: "POST",
    headers: { authorization: `Bearer ${taskToken}`, "content-type": "application/json" },
    body: JSON.stringify({ origin }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, string> };
}

/** Every text-like column of every table in `app`, as the superuser sees it. */
async function scanDatabase(needle: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const cols = await client.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'app' and data_type in ('text', 'jsonb', 'character varying', 'ARRAY')`,
    );
    const hits: string[] = [];
    for (const c of cols.rows) {
      const r = await client.query(
        `select 1 from app."${c.table_name}" where "${c.column_name}"::text ilike $1 limit 1`,
        [`%${needle}%`],
      );
      if (r.rowCount) hits.push(`${c.table_name}.${c.column_name}`);
    }
    return hits;
  } finally {
    await client.end();
  }
}

describe("vault service (ADR-0017)", () => {
  it("saves a login from the form, encrypted, and redirects to a fixed portal path", async () => {
    const f = await family();
    const claims = claimsFor(f);
    const token = await signFormToken(claims, FORM_KEY);
    const r = await post(token, { username: "aarav_k@students.edu.sg", password: CANARY });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`${PORTAL}/start/school?saved=${claims.itemId}`);
    const [saved] = await withUser(db, f.maya, (tx) => vaultItemsMine(tx));
    expect(saved).toMatchObject({
      id: claims.itemId,
      usernameHint: "aa•••@students.edu.sg",
      hasSecret: true,
      // Signed in once to check it (a verify read is queued).
      verifyState: "checking",
    });
    expect(await scanDatabase(CANARY)).toEqual([]);
    expect(await scanDatabase("aarav_k")).toEqual([]);
    expect(lines.join("\n")).not.toContain(CANARY);

    // The token is single use.
    const again = await post(token, { username: "x", password: "y" });
    expect(again.headers.get("location")).toBe(`${PORTAL}/start/school?error=token_used`);
  });

  it("refuses forms from another origin, expired or forged tokens, and empty fields", async () => {
    const f = await family();
    const token = await signFormToken(claimsFor(f), FORM_KEY);
    expect(
      (await post(token, { username: "a", password: "b" }, "https://evil.example.com")).status,
    ).toBe(403);
    const old = await signFormToken(claimsFor(f), FORM_KEY, Date.now() - 11 * 60_000);
    expect((await post(old, { username: "a", password: "b" })).headers.get("location")).toBe(
      `${PORTAL}/vault?error=expired`,
    );
    const forged = await signFormToken(claimsFor(f), "x".repeat(32));
    expect(
      (await post(forged, { username: "a", password: "b" })).headers.get("location"),
    ).toContain("error=expired");
    expect((await post(token, { username: "a" })).headers.get("location")).toContain(
      "error=missing",
    );
    // A child's token can't add logins (the database checks the role).
    const child = await seedUser(adminUrl, "Kid");
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'child')",
        [f.household, child],
      ],
    ]);
    const childToken = await signFormToken({ ...claimsFor(f), userId: child }, FORM_KEY);
    expect(
      (await post(childToken, { username: "a", password: "b" })).headers.get("location"),
    ).toContain("error=not_allowed");
  });

  it("fills only for a live task, the exact origin, and not while paused", async () => {
    const f = await family();
    const claims = claimsFor(f);
    await post(await signFormToken(claims, FORM_KEY), { username: "aarav_k", password: CANARY });
    const taskId = await withUser(db, f.maya, (tx) =>
      vaultRequestRead(tx, claims.itemId, uuidv7()),
    );
    const taskToken = await signTaskToken(
      { taskId, itemId: claims.itemId, origin: MIMS },
      TASK_KEY,
    );
    // Not claimed yet: no lease, no fill.
    expect(await fill(taskToken)).toEqual({ status: 403, body: { refusal: "task" } });
    await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
    expect(await fill(taskToken, "https://evil.example.com")).toEqual({
      status: 403,
      body: { error: "origin" },
    });
    expect(
      await fill(await signTaskToken({ taskId, itemId: claims.itemId, origin: MIMS }, FORM_KEY)),
    ).toEqual({
      status: 401,
      body: { error: "token" },
    });
    expect(await fill(taskToken)).toEqual({
      status: 200,
      body: { username: "aarav_k", password: CANARY },
    });
    await withUser(db, f.maya, (tx) => vaultSetPaused(tx, true));
    expect(await fill(taskToken)).toEqual({ status: 403, body: { refusal: "paused" } });
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("relays a typed check code to that task's runner once, never storing it", async () => {
    const f = await family();
    const claims = claimsFor(f);
    await post(await signFormToken(claims, FORM_KEY), { username: "aarav_k", password: CANARY });
    const taskId = await withUser(db, f.maya, (tx) =>
      vaultRequestRead(tx, claims.itemId, uuidv7()),
    );
    await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
    const checkId = uuidv7();
    await withSystem(db, (tx) =>
      openBrowserCheck(tx, {
        taskId,
        checkId,
        kind: "code",
        ttlSeconds: 600,
        message: { outboxId: uuidv7(), payload: { text: "check" } },
      }),
    );
    const taskToken = await signTaskToken(
      { taskId, itemId: claims.itemId, origin: MIMS },
      TASK_KEY,
    );
    const collect = async (token = taskToken) => {
      const r = await fetch(`${base}/check-code`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      return { status: r.status, body: (await r.json()) as { code?: string | null } };
    };
    const send = (token: string, code: string) =>
      fetch(`${base}/checks/code`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: PORTAL },
        body: new URLSearchParams({ token, code }).toString(),
      });
    expect(await collect()).toEqual({ status: 200, body: { code: null } });

    // Another parent's token (or another task) gets nothing through.
    const stranger = await seedUser(adminUrl, "Stranger");
    const wrong = await send(
      await signCheckToken({ userId: stranger, checkId, taskId }, FORM_KEY),
      "731904",
    );
    expect(wrong.headers.get("location")).toBe(`${PORTAL}/vault/check/${checkId}?error=over`);
    expect(
      (
        await send(await signCheckToken({ userId: f.maya, checkId, taskId }, FORM_KEY), "x")
      ).headers.get("location"),
    ).toContain("error=code");

    const ok = await send(
      await signCheckToken({ userId: f.maya, checkId, taskId }, FORM_KEY),
      "731 904",
    );
    expect(ok.headers.get("location")).toBe(`${PORTAL}/vault/check/${checkId}?sent=1`);
    expect(
      await collect(await signTaskToken({ taskId, itemId: claims.itemId, origin: MIMS }, FORM_KEY)),
    ).toMatchObject({ status: 401 });
    expect(await collect()).toEqual({ status: 200, body: { code: "731904" } });
    expect(await collect()).toEqual({ status: 200, body: { code: null } });
    expect(await scanDatabase("731904")).toEqual([]);
    expect(lines.join("\n")).not.toContain("731904");
  });
});
