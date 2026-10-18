import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { uuidv7 } from "@rift/core";
import { BoxManager } from "@rift/box-manager";
import { FakeBoxProvider } from "@rift/box-manager/testing";
import { DbBoxStore, keyProviderFor } from "@rift/box-runtime";
import {
  boxAccountRemovalsDue,
  createDatabase,
  ensureMyHousehold,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { leaveFamily, leavePreview, removeMember } from "./family";

/**
 * Leaving and removal end to end on the server (ADR-0021 as built): the portal's family
 * functions against Postgres, the real box manager and store, and a fake box agent that records
 * `POST /accounts/remove`. Fictional people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));

const AGENT_TOKEN = "fake-agent-token-0123456789abcdef";
const removed: string[] = [];
const agent = createServer((req: IncomingMessage, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    if (req.headers["x-rift-box-token"] !== AGENT_TOKEN) return void res.writeHead(401).end();
    if (req.method === "POST" && req.url === "/accounts/remove") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { account: string };
      removed.push(body.account);
      return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
    }
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
});
let agentUrl = "";
beforeAll(async () => {
  await new Promise<void>((r) => agent.listen(0, "127.0.0.1", r));
  agentUrl = `http://127.0.0.1:${(agent.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => agent.close(() => r()));
  await pool.end();
});

const manager = new BoxManager({
  provider: new FakeBoxProvider(() => agentUrl),
  store: new DbBoxStore(db, keyProviderFor({ devKey: "11".repeat(32) })),
  healthy: async () => true,
  newToken: () => AGENT_TOKEN,
  metrics: async () => null,
  log: () => undefined,
});

async function q<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

async function person(name: string): Promise<string> {
  const id = await seedUser(adminUrl, name);
  await seed(adminUrl, [
    ["update app.users set status = 'active' where id = $1", [id]],
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
      [uuidv7(), `+9996${Math.floor(Math.random() * 1e8)}`, id],
    ],
  ]);
  return id;
}

async function join(household: string, userId: string, role: "co_admin" | "child") {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, $4)",
      [id, household, userId, role],
    ],
  ]);
  return id;
}

const texts = async (userId: string) =>
  (
    await q<{ text: string }>(
      "select payload->>'text' as text from app.outbox_messages where user_id = $1 order by created_at",
      [userId],
    )
  ).map((r) => r.text);

describe("leaving and removal, with the box (ADR-0021 as built)", () => {
  it("a child leaves: their sign-in goes from the running household box, and both chats hear", async () => {
    const maya = await person("Maya");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const ravi = await person("Ravi");
    await join(household, ravi, "child");
    const box = await manager.forSignIn(maya); // the household box, running
    expect(await leavePreview(db, ravi)).toMatchObject({ role: "child", canLeave: "yes" });

    const r = await leaveFamily(db, ravi, null);
    expect(r).toEqual({ outcome: "left", boxId: box.boxId });
    expect(await manager.removeSignIns(r.boxId ?? "")).toBe(1);
    expect(removed).toContain(ravi);
    expect(await withSystem(db, (tx) => boxAccountRemovalsDue(tx, box.boxId ?? ""))).toEqual([]);
    expect(await texts(maya)).toEqual([
      "Ravi left your family on Otie. Their calendars no longer show on the family's week.",
    ]);
    expect((await texts(ravi))[0]).toMatch(/^You've left your family on Otie\./);
  });

  it("an admin removing a member takes the same path: box sign-in, plan, chat", async () => {
    const maya = await person("Maya");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const arjun = await person("Arjun");
    const arjunMember = await join(household, arjun, "co_admin");
    await seed(adminUrl, [
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household) values ($1, $2, $3, 'claude', 'connected', true)",
        [uuidv7(), arjun, household],
      ],
    ]);
    const box = await manager.forSignIn(maya);
    const r = await removeMember(db, maya, arjunMember);
    expect(r).toEqual({ ok: true, boxId: box.boxId });
    expect(await manager.removeSignIns(r.boxId ?? "")).toBe(1);
    expect(removed).toContain(arjun);
    expect(
      await q("select status, shared_with_household from app.ai_plans where owner_user_id = $1", [
        arjun,
      ]),
    ).toEqual([{ status: "signed_out", shared_with_household: false }]);
    expect((await texts(arjun))[0]).toMatch(/^Maya removed you from your family on Otie\./);
  });

  it("the admin hands over to the co-admin, or is told what to do first", async () => {
    const maya = await person("Maya");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const kid = await person("Aarav");
    await join(household, kid, "child");
    expect((await leaveFamily(db, maya, null)).outcome).toBe("remove_members_first");
    const arjun = await person("Arjun");
    const arjunMember = await join(household, arjun, "co_admin");
    expect(await leavePreview(db, maya)).toMatchObject({
      canLeave: "hand_over",
      coAdminMemberId: arjunMember,
    });
    expect((await leaveFamily(db, maya, arjunMember)).outcome).toBe("left");
    expect(await q("select role from app.household_members where user_id = $1", [arjun])).toEqual([
      { role: "admin" },
    ]);
  });
});
