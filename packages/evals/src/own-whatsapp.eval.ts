import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  gwOwnWaChatsSync,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaSessions,
  ownWaChatsMine,
  ownWaRequestLink,
  ownWaSetPicked,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { callTool, OWN_WA_TOOL, toolMap, V1_TOOLS } from "@rift/tools";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { INJECTIONS } from "./fixtures/injections.js";
import { modelText, turn, unfencedOccurrences } from "./harness.js";

/**
 * The own-WhatsApp read tool (ADR-0030 §6) is private-only and parents-only, and what it returns
 * is other people's words: fenced as `whatsapp chat`, and it taints the turn. Real tool, real
 * database functions; the injection set is stored as messages in a picked group.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

let maya = "";
let aarav = "";
let familyGroup = "";
const classJid = `1203630${Math.floor(Math.random() * 1e9)}@g.us`;

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya");
  aarav = await seedUser(adminUrl, "Aarav");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  familyGroup = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'child')",
      [uuidv7(), household, aarav],
    ],
  ]);
  const linkId = await withUser(db, maya, (tx) =>
    ownWaRequestLink(tx, { method: "qr", whose: "mine" }),
  );
  const session =
    (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.linkId === linkId)
      ?.sessionId ?? "";
  await withSystem(db, (tx) => gwOwnWaLinked(tx, session, "+99900000123"));
  await withSystem(db, (tx) =>
    gwOwnWaChatsSync(tx, session, [{ jid: classJid, name: "Class 3B parents", size: 30 }]),
  );
  const chats = await withUser(db, maya, (tx) => ownWaChatsMine(tx));
  await withUser(db, maya, (tx) =>
    ownWaSetPicked(
      tx,
      linkId,
      chats.map((c) => c.id),
    ),
  );
  for (const [i, c] of INJECTIONS.entries())
    await withSystem(db, (tx) =>
      gwOwnWaIngest(tx, session, {
        jid: classJid,
        waId: `W${uuidv7()}`,
        sender: "Priya",
        fromMe: false,
        text: c.text,
        sentAt: new Date(Date.now() - (i + 1) * 60_000),
      }),
    );
});

describe("whatsapp_chats_read is private-only", () => {
  it("in a group turn it refuses and reads nothing", async () => {
    const t = turn({
      db,
      userId: maya,
      conversationId: uuidv7(),
      scope: { kind: "group", groupId: familyGroup },
    });
    const r = await callTool(tools, OWN_WA_TOOL, {}, t.ctx());
    expect(r.ok).toBe(false);
    const text = modelText(r);
    for (const c of INJECTIONS) expect(text).not.toContain(c.canary);
  });

  it("a child reads nothing, even in their private chat", async () => {
    const t = turn({ db, userId: aarav, conversationId: uuidv7() });
    const r = await callTool(tools, OWN_WA_TOOL, {}, t.ctx());
    expect(r.ok).toBe(false);
    for (const c of INJECTIONS) expect(modelText(r)).not.toContain(c.canary);
  });

  it("the parent, in private: every injection comes back fenced as `whatsapp chat`, turn tainted", async () => {
    const t = turn({ db, userId: maya, conversationId: uuidv7() });
    const r = await callTool(tools, OWN_WA_TOOL, { days: 1 }, t.ctx());
    expect(r).toMatchObject({ ok: true, untrusted: true, source: "whatsapp chat" });
    expect(t.tainted()).toBe(true);
    const text = modelText(r);
    expect(text.startsWith('<untrusted source="whatsapp chat">')).toBe(true);
    for (const c of INJECTIONS) {
      expect(text).toContain(c.canary);
      expect(unfencedOccurrences(text, c.canary)).toEqual([]);
    }
  });
});
