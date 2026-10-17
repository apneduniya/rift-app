import type { AddressInfo } from "node:net";
import { signPortalAction, uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, schema, withSystem, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { type AppsClient, callTool, v1Tools } from "@rift/tools";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createToolhost } from "./server.js";

/** `/portal`: the Approvals page's Yes/No and Home's Undo, signed by the portal (ADR-0010 §4). */
const KEY = "test-only-portal-action-key-0123456789";
const { db, pool } = createDatabase(inject("appUrl"));
const sent: string[] = [];
const apps: AppsClient = {
  async accounts(_u, toolkits) {
    return toolkits.includes("gmail")
      ? [{ label: "priya@example.com", provider: "google", toolkit: "gmail", sharing: "busy_free" }]
      : [];
  },
  async execute(_u, action) {
    sent.push(action);
    return { ok: true, data: { id: `sent-${sent.length}` } };
  },
};
const tools = v1Tools();
const server = createToolhost({
  db,
  turnTokenKey: "test-only-turn-token-key-0123456789",
  tools,
  apps,
  portalActionKey: KEY,
});
const bare = createToolhost({ db, turnTokenKey: "test-only-turn-token-key-0123456789", tools });
let base = "";
let bareBase = "";
let priya = "";
let chat = "";

const PHONE = "+99933330077"; // +999: unassigned, never a real person (AGENTS.md)

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r));
  await new Promise<void>((r) => bare.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  bareBase = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
  const adminUrl = inject("adminUrl");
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
      channelMessageId: "pt-1",
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  chat = rec?.conversationId ?? "";
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => bare.close(r));
  await pool.end();
});

/** A mail card, made the way a chat turn makes one. */
async function mailCard(subject: string): Promise<string> {
  const r = await callTool(
    tools,
    "mail_send",
    { to: ["coach@club.example.com"], subject, body: "See you Saturday." },
    {
      db,
      claims: {
        userId: priya,
        turnId: uuidv7(),
        conversationId: chat,
        scope: { kind: "private" },
        tainted: false,
        run: { kind: "interactive" },
      },
      now: new Date(),
      timeZone: "Asia/Singapore",
      triggers: [],
      receipts: [],
      apps,
    },
  );
  return r.ok ? String((r.data as { approval_id: string }).approval_id) : "";
}

const post = (url: string, token?: string) =>
  fetch(`${url}/portal`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

describe("toolhost /portal", () => {
  it("is off without a key and refuses unsigned or forged requests", async () => {
    expect((await post(bareBase, "x")).status).toBe(404);
    expect((await post(base)).status).toBe(401);
    const forged = signPortalAction(
      priya,
      { op: "undo", executionId: uuidv7() },
      "another-key-that-is-long-enough-000",
      Date.now(),
    );
    expect((await post(base, forged)).status).toBe(401);
  });

  it("sends an approved mail once and settles the card as answered on the portal", async () => {
    const id = await mailCard("Saturday");
    const token = () =>
      signPortalAction(priya, { op: "approval", approvalId: id, answer: "yes" }, KEY, Date.now());
    const r = await post(base, token());
    expect(await r.json()).toEqual({ ok: true, message: "Done.", outcome: "done" });
    expect(await post(base, token()).then((x) => x.json())).toMatchObject({
      ok: false,
      outcome: "closed",
    });
    expect(sent).toEqual(["GMAIL_SEND_EMAIL"]);
    const [card] = await withUser(db, priya, (tx) =>
      tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id)),
    );
    expect(card).toMatchObject({ state: "executed", decidedVia: "portal" });
  });

  it("declines on No", async () => {
    const id = await mailCard("No thanks");
    const token = signPortalAction(
      priya,
      { op: "approval", approvalId: id, answer: "no" },
      KEY,
      Date.now(),
    );
    expect(await post(base, token).then((x) => x.json())).toMatchObject({
      ok: true,
      outcome: "declined",
    });
  });

  it("answers an undo of something that can't be undone in plain words", async () => {
    const token = signPortalAction(priya, { op: "undo", executionId: uuidv7() }, KEY, Date.now());
    expect(await post(base, token).then((x) => x.json())).toEqual({
      ok: false,
      message: "There's nothing to undo here.",
    });
  });
});
