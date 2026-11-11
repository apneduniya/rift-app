import { EventEmitter } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { uuidv7 } from "@rift/core";
import { readOnlyView, type ReadOnlySocketFactory } from "@rift/channels";
import {
  type DataKey,
  DevKeyProvider,
  type EncryptionContext,
  encrypt,
  type KeyProvider,
} from "@rift/crypto";
import {
  createDatabase,
  ensureMyHousehold,
  leaveMyFamily,
  ownWaChatsMine,
  ownWaLinksMine,
  ownWaMessagesForMe,
  ownWaRelink,
  ownWaRequestLink,
  ownWaSetPicked,
  ownWaUnlink,
  withUser,
} from "@rift/db";
import { seed } from "@rift/db/testing";
import pg from "pg";
import { afterAll, describe, expect, inject, it, vi } from "vitest";
import { PgOwnAuthStore, sessionAuthKey } from "./auth-store.js";
import { MemorySessionLocks } from "./locks.js";
import { OwnWaManager } from "./manager.js";
import { accountNumber } from "./session.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const keys = new DevKeyProvider(new Uint8Array(32).fill(9));
const SEND_LIKE = [
  "sendMessage",
  "relayMessage",
  "readMessages",
  "sendReceipt",
  "sendReceipts",
  "sendPresenceUpdate",
  "groupLeave",
  "fetchMessageHistory",
] as const;

/**
 * A full Baileys-shaped socket whose send-like methods are spies. The session only ever gets it
 * through `readOnlyView`, as in production, and the tests check none of them is ever called.
 */
class FakeWhatsApp {
  readonly emitter = new EventEmitter();
  readonly ev = {
    on: (e: string, l: (a: never) => void) =>
      void this.emitter.on(e, l as (...args: unknown[]) => void),
  };
  user: { id: string } | undefined;
  groups: Record<string, { id: string; subject: string; participants: unknown[] }> = {};
  readonly groupFetchAllParticipating = vi.fn(() => Promise.resolve(this.groups));
  readonly requestPairingCode = vi.fn(() => Promise.resolve("FAKE1234"));
  readonly logout = vi.fn(() => Promise.resolve());
  readonly end = vi.fn();
  readonly sendMessage = vi.fn();
  readonly relayMessage = vi.fn();
  readonly readMessages = vi.fn();
  readonly sendReceipt = vi.fn();
  readonly sendReceipts = vi.fn();
  readonly sendPresenceUpdate = vi.fn();
  readonly groupLeave = vi.fn();
  readonly fetchMessageHistory = vi.fn();
  emit(event: string, arg: unknown): void {
    this.emitter.emit(event, arg);
  }
}

/**
 * Counts, per session, the calls that are KMS requests in production. A manager also starts the
 * sessions other tests left linked, so each test counts only its own.
 */
class CountingKeys implements KeyProvider {
  private readonly calls: { kind: "generate" | "unwrap"; session: string | undefined }[] = [];
  generateDataKey(context: EncryptionContext): Promise<DataKey> {
    this.calls.push({ kind: "generate", session: context["session"] });
    return keys.generateDataKey(context);
  }
  unwrapDataKey(wrapped: Uint8Array, keyId: string, context: EncryptionContext) {
    this.calls.push({ kind: "unwrap", session: context["session"] });
    return keys.unwrapDataKey(wrapped, keyId, context);
  }
  of(session: string): { generated: number; unwrapped: number } {
    const mine = this.calls.filter((c) => c.session === session);
    return {
      generated: mine.filter((c) => c.kind === "generate").length,
      unwrapped: mine.filter((c) => c.kind === "unwrap").length,
    };
  }
}

type AuthInit = Parameters<ReadOnlySocketFactory>[0]["auth"];

/** Otie's own number in these tests (fictional, +999). */
const OTIE_NUMBER = "+99900000000";

function harness(provider: KeyProvider = keys) {
  const sockets: FakeWhatsApp[] = [];
  const auths: AuthInit[] = [];
  const factory: ReadOnlySocketFactory = ({ auth }) => {
    const fake = new FakeWhatsApp();
    sockets.push(fake);
    auths.push(auth);
    // The fake carries only the fields the session reads; Baileys types the rest.
    return readOnlyView(fake as unknown as Parameters<typeof readOnlyView>[0]);
  };
  const lines: string[] = [];
  const manager = new OwnWaManager({
    db,
    keys: provider,
    socketFactory: factory,
    locks: new MemorySessionLocks(),
    log: (l) => lines.push(l),
    otieNumbers: [OTIE_NUMBER],
    pollMs: 60_000,
  });
  const latest = () => {
    const s = sockets.at(-1);
    if (!s) throw new Error("no socket yet");
    return s;
  };
  return { manager, sockets, auths, latest, lines };
}

const groupJid = () => `1203630${Math.floor(Math.random() * 1e9)}@g.us`;
/** Fictional numbers in the unassigned +999 range. */
const fakeNumber = () => `+9990${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const jidOf = (e164: string) => `${e164.slice(1)}:7@s.whatsapp.net`;

async function count(query: string, values: unknown[] = []): Promise<number> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const r = await client.query<{ n: string }>(query, values);
    return Number(r.rows[0]?.n ?? 0);
  } finally {
    await client.end();
  }
}

/** A parent with a verified number who asked to link by QR. */
async function parent() {
  const userId = uuidv7();
  const number = fakeNumber();
  await seed(adminUrl, [
    [
      "insert into app.users (id, display_name, time_zone) values ($1, 'Maya', 'Asia/Singapore')",
      [userId],
    ],
    [
      `insert into app.channel_identities (id, user_id, channel, external_id, verified_at)
       values ($1, $2, 'whatsapp', $3, now())`,
      [uuidv7(), userId, number],
    ],
  ]);
  await withUser(db, userId, (tx) => ensureMyHousehold(tx));
  const linkId = await withUser(db, userId, (tx) =>
    ownWaRequestLink(tx, { method: "qr", whose: "mine" }),
  );
  return { userId, number, linkId, sessionId: await sessionOf(linkId) };
}

/** The link's current session id (new at every pairing). */
async function sessionOf(linkId: string): Promise<string> {
  const [row] = await adminQuery<{ session_id: string }>(
    "select session_id from app.own_wa_links where id = $1",
    [linkId],
  );
  return row?.session_id ?? "";
}

/** The link as its linker sees it in the portal. */
const stateOf = async (userId: string, linkId: string) =>
  (await withUser(db, userId, (tx) => ownWaLinksMine(tx))).find((l) => l.id === linkId);

const groupMessage = (
  jid: string,
  id: string,
  text: string,
  at = Math.floor(Date.now() / 1000),
) => ({
  key: { remoteJid: jid, id, fromMe: false, participant: "900000000000009@lid" },
  messageTimestamp: at,
  pushName: "Priya",
  message: { conversation: text },
});

/** Linked, with a class group (picked) and a book club (not picked). */
async function linked() {
  const h = harness();
  const p = await parent();
  await h.manager.tick();
  const fake = h.latest();
  fake.emit("connection.update", { qr: "2@fictional-qr-ref" });
  await vi.waitFor(async () =>
    expect((await stateOf(p.userId, p.linkId))?.pairingQr).toBe("2@fictional-qr-ref"),
  );
  const classJid = groupJid();
  const clubJid = groupJid();
  fake.groups = {
    [classJid]: { id: classJid, subject: "Class 3B parents", participants: [{}, {}, {}] },
    [clubJid]: { id: clubJid, subject: "Book club", participants: [{}] },
  };
  fake.user = { id: jidOf(p.number) };
  fake.emit("connection.update", { connection: "open" });
  await vi.waitFor(async () => {
    expect((await withUser(db, p.userId, (tx) => ownWaChatsMine(tx))).length).toBe(2);
  });
  const chats = await withUser(db, p.userId, (tx) => ownWaChatsMine(tx));
  const classId = chats.find((c) => c.name === "Class 3B parents")?.id ?? "";
  await withUser(db, p.userId, (tx) => ownWaSetPicked(tx, p.linkId, [classId]));
  await h.manager.tick(Date.now() + 60_000); // refreshes the picked groups
  return { ...h, ...p, fake, classJid, clubJid, classId };
}

function expectNoSends(sockets: readonly FakeWhatsApp[]) {
  for (const s of sockets)
    for (const name of SEND_LIKE) expect(s[name], name).not.toHaveBeenCalled();
}

describe("own WhatsApp session (ADR-0030)", () => {
  it("parses the linked account's number", () => {
    expect(accountNumber("99900000001:12@s.whatsapp.net")).toBe("+99900000001");
    expect(accountNumber("900000000000001@lid")).toBeNull();
    expect(accountNumber(undefined)).toBeNull();
  });

  it("stores a burst of picked-group messages in Postgres only: no turn, no chat row, no send", async () => {
    const t = await linked();
    // Scoped to this person: other test files write chat rows in parallel.
    const mine = {
      turns: ["select count(*) as n from app.turns where user_id = $1", [t.userId]],
      messages: [
        `select count(*) as n from app.messages m join app.conversations c on c.id = m.conversation_id
         where c.user_id = $1`,
        [t.userId],
      ],
      outbox: ["select count(*) as n from app.outbox_messages where user_id = $1", [t.userId]],
      conversations: ["select count(*) as n from app.conversations where user_id = $1", [t.userId]],
    } as const;
    const burst = Array.from({ length: 500 }, (_, i) =>
      groupMessage(t.classJid, `C${i}-${uuidv7()}`, `Reminder ${i}: PE kit`),
    );
    t.fake.emit("messages.upsert", { type: "notify", messages: burst });
    t.fake.emit("messages.upsert", {
      type: "notify",
      messages: [groupMessage(t.clubJid, `B-${uuidv7()}`, "Chapter 4 by Sunday")],
    });
    await t.manager.session(t.sessionId)?.idle();

    const chats = await withUser(db, t.userId, (tx) => ownWaChatsMine(tx));
    expect(chats.find((c) => c.name === "Class 3B parents")?.messageCount).toBe(500);
    expect(chats.find((c) => c.name === "Book club")?.messageCount).toBe(0);
    for (const [query, values] of Object.values(mine))
      expect(await count(query, [...values])).toBe(0);
    expectNoSends(t.sockets);
    await t.manager.stop();
    // 500 messages are stored one transaction each, as live ones are: about 12 s alone, past 30 s
    // during a full `pnpm check` on the CI box (OT-074). ADR-0030 sets the burst at 500.
  }, 90_000);

  it("redacts pasted secrets before storing", async () => {
    const t = await linked();
    t.fake.emit("messages.upsert", {
      type: "notify",
      messages: [
        groupMessage(t.classJid, `S-${uuidv7()}`, "My card is 4111 1111 1111 1111 exp 12/29"),
      ],
    });
    await t.manager.session(t.sessionId)?.idle();
    const [stored] = await withUser(db, t.userId, (tx) =>
      ownWaMessagesForMe(tx, { chatIds: [t.classId], since: new Date(0), limit: 5 }),
    );
    expect(stored?.text).not.toContain("4111 1111 1111 1111");
    await t.manager.stop();
  });

  it("links any phone: no check against the parent's own number", async () => {
    const h = harness();
    const p = await parent();
    await h.manager.tick();
    const fake = h.latest();
    fake.user = { id: jidOf(fakeNumber()) }; // not the parent's verified number
    fake.emit("connection.update", { connection: "open" });
    await vi.waitFor(() => expect(h.manager.session(p.sessionId)?.isLinked).toBe(true));
    expect(await stateOf(p.userId, p.linkId)).toMatchObject({ status: "linked", endReason: null });
    expect(fake.logout).not.toHaveBeenCalled();
    expectNoSends(h.sockets);
    await h.manager.stop();
  });

  it("refuses Otie's own number and logs that device out", async () => {
    const h = harness();
    const p = await parent();
    await h.manager.tick();
    const fake = h.latest();
    fake.user = { id: jidOf(OTIE_NUMBER) };
    fake.emit("connection.update", { connection: "open" });
    await vi.waitFor(async () => {
      expect(await stateOf(p.userId, p.linkId)).toMatchObject({
        status: "ended",
        endReason: "otie_number",
      });
    });
    await vi.waitFor(() => expect(fake.logout).toHaveBeenCalled());
    expect(h.manager.session(p.sessionId)).toBeUndefined();
    expectNoSends(h.sockets);
    await h.manager.stop();
  });

  it("runs several sessions for one parent; an account already live is refused (`already_linked`)", async () => {
    const h = harness();
    const p = await parent();
    const second = await withUser(db, p.userId, (tx) =>
      ownWaRequestLink(tx, { method: "qr", whose: "other", label: "Work phone" }),
    );
    const third = await withUser(db, p.userId, (tx) =>
      ownWaRequestLink(tx, { method: "qr", whose: "other" }),
    );
    await h.manager.tick();
    // Sessions start in link order: these three are the newest.
    const [a, b, c] = h.sockets.slice(-3);
    if (!a || !b || !c) throw new Error("sessions not started");
    const work = fakeNumber();
    a.user = { id: jidOf(p.number) };
    b.user = { id: jidOf(work) };
    c.user = { id: jidOf(work) }; // the work phone again
    a.emit("connection.update", { connection: "open" });
    b.emit("connection.update", { connection: "open" });
    await vi.waitFor(() => expect(h.manager.session(p.sessionId)?.isLinked).toBe(true));
    const secondSession = await sessionOf(second);
    await vi.waitFor(() => expect(h.manager.session(secondSession)?.isLinked).toBe(true));
    expect(h.manager.counts().linked).toBe(2);
    expect(h.manager.counts().sessions).toBeGreaterThanOrEqual(3);

    c.emit("connection.update", { connection: "open" });
    await vi.waitFor(async () =>
      expect(await stateOf(p.userId, third)).toMatchObject({
        status: "ended",
        endReason: "already_linked",
      }),
    );
    await vi.waitFor(() => expect(c.logout).toHaveBeenCalled());
    expect(a.logout).not.toHaveBeenCalled();
    expect(b.logout).not.toHaveBeenCalled();
    expect(await stateOf(p.userId, second)).toMatchObject({
      status: "linked",
      label: "Work phone",
    });
    expect(h.manager.counts().linked).toBe(2);
    expectNoSends(h.sockets);
    await h.manager.stop();
    expect(h.manager.counts()).toEqual({ sessions: 0, linked: 0 });
  });

  it("pairs by code with the number the parent typed", async () => {
    const h = harness();
    const p = await parent();
    const number = fakeNumber();
    await withUser(db, p.userId, (tx) => ownWaRelink(tx, p.linkId, "code", number));
    await h.manager.tick();
    const fake = h.latest();
    fake.emit("connection.update", { qr: "2@fictional-qr-ref" });
    await vi.waitFor(() => expect(fake.requestPairingCode).toHaveBeenCalledWith(number.slice(1)));
    await vi.waitFor(async () =>
      expect((await stateOf(p.userId, p.linkId))?.pairingCode).toBe("FAKE1234"),
    );
    expect(h.lines.join("\n")).not.toContain(number.slice(1));
    expectNoSends(h.sockets);
    await h.manager.stop();
  });

  it("an unlink in the portal logs the device out, wipes keys and keeps the messages", async () => {
    const t = await linked();
    t.fake.emit("creds.update", {});
    t.fake.emit("messages.upsert", {
      type: "notify",
      messages: [groupMessage(t.classJid, `U-${uuidv7()}`, "Trip forms due Monday")],
    });
    await t.manager.session(t.sessionId)?.idle();
    await vi.waitFor(async () =>
      expect(
        await count("select count(*) as n from app.own_wa_auth where session_id = $1", [
          t.sessionId,
        ]),
      ).toBeGreaterThan(0),
    );

    const wrappedKey =
      "select count(*) as n from app.own_wa_links where session_id = $1 and auth_key is not null";
    expect(await count(wrappedKey, [t.sessionId])).toBe(1);

    await withUser(db, t.userId, (tx) => ownWaUnlink(tx, t.linkId));
    await t.manager.tick(Date.now() + 120_000);

    expect(t.fake.logout).toHaveBeenCalled();
    expect(t.manager.session(t.sessionId)).toBeUndefined();
    await t.manager.stop();
    expect(
      await count("select count(*) as n from app.own_wa_auth where session_id = $1", [t.sessionId]),
    ).toBe(0);
    expect(await count(wrappedKey, [t.sessionId])).toBe(0);
    const chats = await withUser(db, t.userId, (tx) => ownWaChatsMine(tx));
    const cls = chats.find((c) => c.id === t.classId);
    expect(cls?.messageCount).toBe(1);
    expect(cls?.disconnectedAt).toBeInstanceOf(Date);
    expectNoSends(t.sockets);
  });

  it("leaving the family logs the device out on the next poll, like an unlink", async () => {
    const t = await linked();
    t.fake.emit("creds.update", {});
    t.fake.emit("messages.upsert", {
      type: "notify",
      messages: [groupMessage(t.classJid, `L-${uuidv7()}`, "Sports day is Friday")],
    });
    await t.manager.session(t.sessionId)?.idle();

    // Alone in the family, so leaving closes it.
    expect((await withUser(db, t.userId, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    await t.manager.tick(Date.now() + 120_000);

    expect(t.fake.logout).toHaveBeenCalled();
    expect(t.fake.end).toHaveBeenCalled();
    expect(t.manager.session(t.sessionId)).toBeUndefined();
    await t.manager.stop();
    expect(
      await count("select count(*) as n from app.own_wa_auth where session_id = $1", [t.sessionId]),
    ).toBe(0);
    expect(await stateOf(t.userId, t.linkId)).toMatchObject({
      status: "ended",
      endReason: "left_household",
    });
    expect(
      await count("select count(*) as n from app.own_wa_messages where user_id = $1", [t.userId]),
    ).toBe(1);
    expectNoSends(t.sockets);
  });

  it("a relink resumes after the cursor from history sync, without duplicates, and closes the gap", async () => {
    const t = await linked();
    const t0 = Math.floor(Date.now() / 1000) - 3_600;
    const old = groupMessage(t.classJid, `R0-${uuidv7()}`, "Old news", t0);
    t.fake.emit("messages.upsert", { type: "notify", messages: [old] });
    await t.manager.session(t.sessionId)?.idle();
    await withUser(db, t.userId, (tx) => ownWaUnlink(tx, t.linkId));
    await t.manager.tick(Date.now() + 120_000);

    // Relink that phone: a new session on the same link.
    await withUser(db, t.userId, (tx) => ownWaRelink(tx, t.linkId, "qr"));
    const next = await sessionOf(t.linkId);
    expect(next).not.toBe(t.sessionId);
    await t.manager.tick(Date.now() + 180_000);
    const fake = t.latest();
    fake.user = { id: jidOf(t.number) };
    fake.emit("connection.update", { connection: "open" });
    await vi.waitFor(() => expect(t.manager.session(next)?.isLinked).toBe(true));
    const gap = groupMessage(t.classJid, `R1-${uuidv7()}`, "Sent while unlinked", t0 + 600);
    fake.emit("messaging-history.set", {
      messages: [old, gap, groupMessage(t.clubJid, `RB-${uuidv7()}`, "not picked", t0 + 700)],
    });
    await t.manager.session(next)?.idle();

    const cls = (await withUser(db, t.userId, (tx) => ownWaChatsMine(tx))).find(
      (c) => c.id === t.classId,
    );
    expect(cls).toMatchObject({
      messageCount: 2,
      disconnectedAt: null,
      gapFrom: null,
      gapTo: null,
    });
    expectNoSends(t.sockets);
    await t.manager.stop();
  });

  it("after a gateway restart, the backlog that arrives with `open` is stored, not dropped", async () => {
    const t = await linked();
    await t.manager.stop(); // close: the link stays
    const again = harness();
    await again.manager.tick();
    const fake = again.latest();
    fake.user = { id: jidOf(t.number) };
    const backlog = groupMessage(t.classJid, `K-${uuidv7()}`, "Sent while the gateway was down");
    // Same tick, no settle: the link check and picked groups are still loading.
    fake.emit("connection.update", { connection: "open" });
    fake.emit("messages.upsert", { type: "append", messages: [backlog] });
    await vi.waitFor(() => expect(again.manager.session(t.sessionId)?.isLinked).toBe(true));
    await again.manager.session(t.sessionId)?.idle();
    const cls = (await withUser(db, t.userId, (tx) => ownWaChatsMine(tx))).find(
      (c) => c.id === t.classId,
    );
    expect(cls?.messageCount).toBe(1);
    expectNoSends(again.sockets);
    await again.manager.stop();
  });

  it("a logout from the phone (401) ends the session like an unlink", async () => {
    const t = await linked();
    t.fake.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });
    await vi.waitFor(async () => {
      expect(await stateOf(t.userId, t.linkId)).toMatchObject({
        status: "ended",
        endReason: "logged_out",
      });
    });
    expect(t.manager.session(t.sessionId)).toBeUndefined();
    await t.manager.stop();
  });
});

/** The session's data key, as a gateway start resolves it. */
async function authKey(sessionId: string) {
  const key = await sessionAuthKey(db, sessionId, keys);
  if (!key) throw new Error("session gone");
  return key;
}

async function adminQuery<T>(query: string, values: unknown[]): Promise<T[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return (await client.query(query, values)).rows as T[];
  } finally {
    await client.end();
  }
}

describe("PgOwnAuthStore (ADR-0030 §3)", () => {
  it("a burst of key writes costs one GenerateDataKey and no unwrap; a restart, one unwrap", async () => {
    const counting = new CountingKeys();
    const h = harness(counting);
    const p = await parent();
    await h.manager.tick();
    expect(counting.of(p.sessionId)).toEqual({ generated: 1, unwrapped: 0 });

    const auth = h.auths.at(-1);
    if (!auth) throw new Error("no socket yet");
    for (let round = 0; round < 20; round++) {
      const sessions: Record<string, { record: string }> = {};
      for (let i = 0; i < 25; i++) sessions[`${round}-${i}@lid`] = { record: `r${round}-${i}` };
      // Plain stand-ins for Signal session records: the store serialises whatever it is given.
      await auth.keys.set({ session: sessions } as unknown as Parameters<typeof auth.keys.set>[0]);
      h.latest().emit("creds.update", {});
    }
    await vi.waitFor(async () =>
      expect(
        await count("select count(*) as n from app.own_wa_auth where session_id = $1", [
          p.sessionId,
        ]),
      ).toBe(501),
    );
    expect(counting.of(p.sessionId)).toEqual({ generated: 1, unwrapped: 0 });
    const rows = await adminQuery<{ value_ct: string }>(
      "select value_ct from app.own_wa_auth where session_id = $1",
      [p.sessionId],
    );
    expect(rows.every((r) => (JSON.parse(r.value_ct) as { v: number }).v === 2)).toBe(true);
    expect(rows.some((r) => r.value_ct.includes("r0-0"))).toBe(false);
    await h.manager.stop(); // close: the link and its key stay

    const again = harness(counting);
    await again.manager.tick();
    const read = await again.auths.at(-1)?.keys.get("session", ["0-0@lid"] as never[]);
    expect(read).toEqual({ "0-0@lid": { record: "r0-0" } });
    expect(counting.of(p.sessionId)).toEqual({ generated: 1, unwrapped: 1 });
    await again.manager.stop();
  });

  it("stores envelopes bound to the session; a copied row won't decrypt", async () => {
    const p = await parent();
    const store = new PgOwnAuthStore(db, p.sessionId, keys, await authKey(p.sessionId));
    await store.set({ creds: '{"noiseKey":"private-test-value"}' });
    expect(await store.get("creds")).toContain("private-test-value");
    const [row] = await adminQuery<{ value_ct: string }>(
      "select value_ct from app.own_wa_auth where session_id = $1 and key = 'creds'",
      [p.sessionId],
    );
    const ct = row?.value_ct;
    expect(ct).not.toContain("private-test-value");
    const other = await parent();
    await adminQuery(
      "insert into app.own_wa_auth (session_id, key, value_ct) values ($1, 'creds', $2), ($1, 'keys/x', $2)",
      [other.sessionId, ct],
    );
    const otherStore = new PgOwnAuthStore(
      db,
      other.sessionId,
      keys,
      await authKey(other.sessionId),
    );
    await expect(otherStore.get("creds")).rejects.toThrow();
    // Same session, another key name: refused too.
    await adminQuery(
      "insert into app.own_wa_auth (session_id, key, value_ct) values ($1, 'keys/x', $2)",
      [p.sessionId, ct],
    );
    await expect(store.get("keys/x")).rejects.toThrow();
  });

  it("still reads rows written in the per-record format; rewrites them in the new one", async () => {
    const p = await parent();
    const context = { table: "own_wa_auth", session: p.sessionId, key: "creds" };
    await adminQuery(
      "insert into app.own_wa_auth (session_id, key, value_ct) values ($1, 'creds', $2)",
      [p.sessionId, await encrypt(keys, '{"old":"format"}', context)],
    );
    const store = new PgOwnAuthStore(db, p.sessionId, keys, await authKey(p.sessionId));
    expect(await store.get("creds")).toBe('{"old":"format"}');
    await store.set({ creds: '{"new":"format"}' });
    const [row] = await adminQuery<{ value_ct: string }>(
      "select value_ct from app.own_wa_auth where session_id = $1 and key = 'creds'",
      [p.sessionId],
    );
    expect((JSON.parse(row?.value_ct ?? "{}") as { v: number }).v).toBe(2);
    expect(await store.get("creds")).toBe('{"new":"format"}');
  });

  it("keeps one key per session: a second start gets the same key, a new pairing a new one", async () => {
    const p = await parent();
    const first = await authKey(p.sessionId);
    const sealed = first.encrypt("x", { k: "1" });
    expect((await authKey(p.sessionId)).decrypt(sealed, { k: "1" })).toBe("x");
    await withUser(db, p.userId, (tx) => ownWaRelink(tx, p.linkId, "code", fakeNumber()));
    const next = await sessionOf(p.linkId);
    await expect(authKey(next).then((k) => k.decrypt(sealed, { k: "1" }))).rejects.toThrow();
    // The old session ended with the new pairing: its key is gone.
    expect(await sessionAuthKey(db, p.sessionId, keys)).toBeNull();
  });

  it("goes quiet once the session is unlinked: no key is written back", async () => {
    const p = await parent();
    const store = new PgOwnAuthStore(db, p.sessionId, keys, await authKey(p.sessionId));
    await withUser(db, p.userId, (tx) => ownWaUnlink(tx, p.linkId));
    await store.set({ creds: "late" });
    expect(store.gone).toBe(true);
    expect(await store.get("creds")).toBeNull();
    expect(await sessionAuthKey(db, p.sessionId, keys)).toBeNull();
  });
});

describe("no send path, structurally (ADR-0030 §2)", () => {
  it("the personal-session code never reaches the outbox, turns, the box or a send method", async () => {
    const dir = new URL(".", import.meta.url).pathname;
    const files = (await readdir(dir)).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(2);
    for (const f of files) {
      // Code only: comments may name what the module never does.
      const src = (await readFile(join(dir, f), "utf8"))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      for (const banned of [
        /from "\.\.\/gateway\.js"/,
        /from "\.\.\/wake\.js"/,
        /from "\.\.\/enqueue\.js"/,
        /from "\.\.\/presence\.js"/,
        /from "\.\.\/media\.js"/,
        /from "\.\.\/adapters\.js"/,
        /from "\.\.\/whatsapp\/live-adapter\.js"/,
        /from "baileys"/,
        /\bOutboundGate\b|\bPresenceGate\b|\bChannelAdapter\b|\bmakeBaileysSocket\b/,
        /\bsendMessage\b|\breadMessages\b|\bsendPresenceUpdate\b|\brelayMessage\b/,
        /\boutbox\b|\benqueueTurn\b|\bforTurn\b|\bBoxWaker\b/i,
      ])
        expect(src, `${f} must not match ${String(banned)}`).not.toMatch(banned);
    }
  });
});
