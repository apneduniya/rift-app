import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { ensureMyHousehold } from "./identity.js";
import {
  gwOwnWaAuthGet,
  gwOwnWaAuthSet,
  gwOwnWaChatsSync,
  gwOwnWaEdit,
  gwOwnWaEnded,
  gwOwnWaGapClosed,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaPairing,
  gwOwnWaPicked,
  gwOwnWaPurge,
  gwOwnWaResume,
  gwOwnWaRevoke,
  gwOwnWaSessions,
  type OwnWaIngest,
  ownWaChatsMine,
  OwnWaError,
  ownWaForget,
  ownWaMessagesForMe,
  ownWaRequestLink,
  ownWaSetPicked,
  ownWaState,
  ownWaUnlink,
} from "./own-whatsapp.js";
import { ownWaAuth, ownWaChats, ownWaLinks, ownWaMessages } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

/** Fictional numbers in the unassigned +999 range. */
const fakeNumber = () => `+9990${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const groupJid = () => `1203630${Math.floor(Math.random() * 1e9)}@g.us`;

async function verify(userId: string): Promise<string> {
  const number = fakeNumber();
  await seed(adminUrl, [
    [
      `insert into app.channel_identities (id, user_id, channel, external_id, verified_at)
       values ($1, $2, 'whatsapp', $3, now())`,
      [uuidv7(), userId, number],
    ],
  ]);
  return number;
}

/** Maya (admin) and Ravi (co-admin) with verified numbers, and Aarav (child) with one too. */
async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const ravi = await seedUser(adminUrl, "Ravi");
  const aarav = await seedUser(adminUrl, "Aarav");
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role)
       values ($1, $2, $3, 'co_admin'), ($4, $2, $5, 'child')`,
      [uuidv7(), household, ravi, uuidv7(), aarav],
    ],
  ]);
  return {
    maya,
    ravi,
    aarav,
    mayaNumber: await verify(maya),
    raviNumber: await verify(ravi),
    aaravNumber: await verify(aarav),
  };
}

/** Maya linked, with three groups listed (none picked). */
async function linkedMaya() {
  const f = await family();
  const session = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, "qr"));
  expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, session, f.mayaNumber))).toBe("linked");
  const [classJid, swimJid, otherJid] = [groupJid(), groupJid(), groupJid()];
  await withSystem(db, (tx) =>
    gwOwnWaChatsSync(tx, session, [
      { jid: classJid, name: "Class 3B parents", size: 38 },
      { jid: swimJid, name: "Swim squad", size: 12 },
      { jid: otherJid, name: "Book club", size: 9 },
    ]),
  );
  const chats = await withUser(db, f.maya, (tx) => ownWaChatsMine(tx));
  const idOf = (name: string) => chats.find((c) => c.name === name)?.id ?? "";
  return {
    ...f,
    session,
    classJid,
    swimJid,
    otherJid,
    classId: idOf("Class 3B parents"),
    swimId: idOf("Swim squad"),
    otherId: idOf("Book club"),
  };
}

const msg = (jid: string, over: Partial<OwnWaIngest> = {}): OwnWaIngest => ({
  jid,
  waId: `WA${uuidv7()}`,
  sender: "Priya",
  fromMe: false,
  text: "Bring the PE kit on Friday",
  sentAt: new Date(),
  ...over,
});

const ingest = (session: string, m: OwnWaIngest) =>
  withSystem(db, (tx) => gwOwnWaIngest(tx, session, m));

describe("own WhatsApp tables (ADR-0029)", () => {
  it("are not readable or writable by the app role, with or without a user", async () => {
    const maya = await seedUser(adminUrl, "Maya");
    for (const table of [ownWaLinks, ownWaAuth, ownWaChats, ownWaMessages]) {
      expect(await pgErrorOf(withSystem(db, (tx) => tx.select().from(table)))).toMatch(
        /permission denied/,
      );
      expect(await pgErrorOf(withUser(db, maya, (tx) => tx.select().from(table)))).toMatch(
        /permission denied/,
      );
    }
    expect(
      await pgErrorOf(
        withSystem(db, (tx) =>
          tx.insert(ownWaAuth).values({ sessionId: uuidv7(), key: "creds", valueCt: "x" }),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("the internal helpers are not callable by the app role", async () => {
    const maya = await seedUser(adminUrl, "Maya");
    expect(
      await pgErrorOf(
        withSystem(db, (tx) =>
          tx.execute(sql`select app_private.own_wa_end(${maya}::uuid, 'unlinked')`),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});

describe("linking (ADR-0029 §1, §4)", () => {
  it("only parents with a verified number may link; children may not", async () => {
    const f = await family();
    await expect(withUser(db, f.aarav, (tx) => ownWaRequestLink(tx, "qr"))).rejects.toEqual(
      new OwnWaError("not_allowed"),
    );
    const lone = await seedUser(adminUrl, "Lone");
    await withUser(db, lone, (tx) => ensureMyHousehold(tx));
    await expect(withUser(db, lone, (tx) => ownWaRequestLink(tx, "code"))).rejects.toEqual(
      new OwnWaError("no_number"),
    );
    expect(await withUser(db, f.ravi, (tx) => ownWaRequestLink(tx, "code"))).toMatch(/-/);
  });

  it("shows the pairing QR only to its owner and only while fresh", async () => {
    const f = await family();
    const session = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, "qr"));
    const sessions = await withSystem(db, (tx) => gwOwnWaSessions(tx));
    expect(sessions.find((s) => s.sessionId === session)).toMatchObject({
      userId: f.maya,
      status: "pairing",
      ownNumber: f.mayaNumber,
    });
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, session, {
        qr: "2@fictional-ref",
        code: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    expect(await withUser(db, f.maya, (tx) => ownWaState(tx))).toMatchObject({
      status: "pairing",
      pairingQr: "2@fictional-ref",
    });
    expect(await withUser(db, f.ravi, (tx) => ownWaState(tx))).toBeNull();
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, session, { qr: "2@old", code: null, expiresAt: new Date(Date.now() - 1) }),
    );
    expect((await withUser(db, f.maya, (tx) => ownWaState(tx)))?.pairingQr).toBeNull();
  });

  it("refuses an account that isn't the person's own number, and wipes its keys", async () => {
    const f = await family();
    const session = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, "qr"));
    expect(
      await withSystem(db, (tx) => gwOwnWaAuthSet(tx, session, new Map([["creds", "ct"]]))),
    ).toBe(true);
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, session, f.raviNumber))).toBe(
      "other_account",
    );
    expect((await withSystem(db, (tx) => gwOwnWaAuthGet(tx, session, ["creds"]))).size).toBe(0);
    expect(await withUser(db, f.maya, (tx) => ownWaState(tx))).toMatchObject({
      status: "ended",
      endReason: "other_account",
    });
  });

  it("lists only groups, never ones the Otie number is already in", async () => {
    const f = await family();
    const session = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, "qr"));
    await withSystem(db, (tx) => gwOwnWaLinked(tx, session, f.mayaNumber));
    const otieGroup = groupJid();
    await seed(adminUrl, [
      [
        "insert into app.chat_groups (id, external_id, name) values ($1, $2, 'Family')",
        [uuidv7(), otieGroup],
      ],
    ]);
    const n = await withSystem(db, (tx) =>
      gwOwnWaChatsSync(tx, session, [
        { jid: otieGroup, name: "Family", size: 4 },
        { jid: "6590000000@s.whatsapp.net", name: "A person", size: null },
        { jid: groupJid(), name: "Tuition", size: 6 },
      ]),
    );
    expect(n).toBe(1);
    expect((await withUser(db, f.maya, (tx) => ownWaChatsMine(tx))).map((c) => c.name)).toEqual([
      "Tuition",
    ]);
  });
});

describe("allowlist (ADR-0029 §1, §5)", () => {
  it("stores nothing until a group is picked, then only picked groups, once each", async () => {
    const m = await linkedMaya();
    expect(await ingest(m.session, msg(m.classJid))).toBe(false);
    expect(await withSystem(db, (tx) => gwOwnWaPicked(tx, m.session))).toEqual(new Set());

    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId]));
    expect(await withSystem(db, (tx) => gwOwnWaPicked(tx, m.session))).toEqual(
      new Set([m.classJid]),
    );
    const first = msg(m.classJid);
    expect(await ingest(m.session, first)).toBe(true);
    expect(await ingest(m.session, first)).toBe(false); // duplicate
    expect(await ingest(m.session, msg(m.swimJid))).toBe(false); // not picked
    expect(await ingest(m.session, msg(groupJid()))).toBe(false); // not even listed

    const chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.find((c) => c.id === m.classId)).toMatchObject({ picked: true, messageCount: 1 });
    expect(chats.find((c) => c.id === m.swimId)).toMatchObject({ picked: false, messageCount: 0 });
  });

  it("a person can only pick their own chats, and a child can't pick at all", async () => {
    const m = await linkedMaya();
    await expect(withUser(db, m.ravi, (tx) => ownWaSetPicked(tx, [m.classId]))).rejects.toEqual(
      new OwnWaError("unknown_chat"),
    );
    await expect(withUser(db, m.aarav, (tx) => ownWaSetPicked(tx, [m.classId]))).rejects.toEqual(
      new OwnWaError("not_allowed"),
    );
  });

  it("each person reads only their own groups; a co-admin can't read the admin's", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId]));
    await ingest(m.session, msg(m.classJid, { text: "Concert moved to Thursday" }));
    const since = new Date(Date.now() - 86_400_000);
    const mine = await withUser(db, m.maya, (tx) =>
      ownWaMessagesForMe(tx, { chatId: null, since, limit: 50 }),
    );
    expect(mine.map((x) => x.text)).toEqual(["Concert moved to Thursday"]);
    expect(mine[0]).toMatchObject({ chatName: "Class 3B parents", sender: "Priya", picked: true });
    expect(
      await withUser(db, m.ravi, (tx) =>
        ownWaMessagesForMe(tx, { chatId: m.classId, since, limit: 50 }),
      ),
    ).toEqual([]);
    expect(
      await withSystem(db, (tx) => ownWaMessagesForMe(tx, { chatId: null, since, limit: 50 })),
    ).toEqual([]);
  });

  it("delete for everyone removes the stored copy; an edit replaces it", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId]));
    const a = msg(m.classJid, { text: "first" });
    const b = msg(m.classJid, { text: "second" });
    await ingest(m.session, a);
    await ingest(m.session, b);
    expect(await withSystem(db, (tx) => gwOwnWaRevoke(tx, m.session, m.classJid, a.waId))).toBe(
      true,
    );
    expect(
      await withSystem(db, (tx) =>
        gwOwnWaEdit(tx, m.session, m.classJid, b.waId, "second, edited"),
      ),
    ).toBe(true);
    const since = new Date(Date.now() - 86_400_000);
    const left = await withUser(db, m.maya, (tx) =>
      ownWaMessagesForMe(tx, { chatId: m.classId, since, limit: 50 }),
    );
    expect(left.map((x) => x.text)).toEqual(["second, edited"]);
  });
});

describe("unlink, relink, delete (ADR-0029 §7)", () => {
  it("unlink wipes the keys, keeps messages and picks, and marks chats disconnected", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId, m.swimId]));
    await withSystem(db, (tx) =>
      gwOwnWaAuthSet(
        tx,
        m.session,
        new Map([
          ["creds", "ct"],
          ["keys/a/1", "ct2"],
        ]),
      ),
    );
    const kept = msg(m.classJid, { sentAt: new Date(Date.now() - 60_000) });
    await ingest(m.session, kept);

    expect(await withUser(db, m.maya, (tx) => ownWaUnlink(tx))).toBe(m.session);

    expect(
      (await withSystem(db, (tx) => gwOwnWaAuthGet(tx, m.session, ["creds", "keys/a/1"]))).size,
    ).toBe(0);
    // A socket still open can't write keys back, or store anything.
    expect(
      await withSystem(db, (tx) => gwOwnWaAuthSet(tx, m.session, new Map([["creds", "late"]]))),
    ).toBe(false);
    expect((await withSystem(db, (tx) => gwOwnWaAuthGet(tx, m.session, ["creds"]))).size).toBe(0);
    expect(await ingest(m.session, msg(m.classJid))).toBe(false);
    expect(
      (await withSystem(db, (tx) => gwOwnWaSessions(tx))).some((s) => s.sessionId === m.session),
    ).toBe(false);

    const chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    const cls = chats.find((c) => c.id === m.classId);
    expect(cls).toMatchObject({ picked: true, messageCount: 1 });
    expect(cls?.disconnectedAt).toBeInstanceOf(Date);
    const since = new Date(Date.now() - 86_400_000);
    const stored = await withUser(db, m.maya, (tx) =>
      ownWaMessagesForMe(tx, { chatId: null, since, limit: 50 }),
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]?.disconnectedAt).toBeInstanceOf(Date);
  });

  it("relink resumes picked chats from their cursor, records the gap, and de-duplicates", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId]));
    const before = msg(m.classJid, { sentAt: new Date(Date.now() - 3_600_000) });
    await ingest(m.session, before);
    await withUser(db, m.maya, (tx) => ownWaUnlink(tx));

    const next = await withUser(db, m.maya, (tx) => ownWaRequestLink(tx, "qr"));
    expect(next).not.toBe(m.session);
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, next, m.mayaNumber))).toBe("linked");
    const resume = await withSystem(db, (tx) => gwOwnWaResume(tx, next));
    expect(resume).toEqual([expect.objectContaining({ jid: m.classJid, cursorId: before.waId })]);
    expect(resume[0]?.cursorAt.getTime()).toBe(before.sentAt.getTime());
    const chat = (await withUser(db, m.maya, (tx) => ownWaChatsMine(tx))).find(
      (c) => c.id === m.classId,
    );
    expect(chat?.disconnectedAt).toBeNull();
    expect(chat?.gapFrom).toBeInstanceOf(Date);
    expect(chat?.gapTo).toBeInstanceOf(Date);

    // History sync replays the old message and one from the gap: only the new one is stored.
    expect(await ingest(next, before)).toBe(false);
    expect(await ingest(next, msg(m.classJid, { sentAt: new Date(Date.now() - 600_000) }))).toBe(
      true,
    );
    expect(await withSystem(db, (tx) => gwOwnWaGapClosed(tx, next, m.classJid))).toBe(true);
    const closed = (await withUser(db, m.maya, (tx) => ownWaChatsMine(tx))).find(
      (c) => c.id === m.classId,
    );
    expect(closed).toMatchObject({ gapFrom: null, gapTo: null, messageCount: 2 });
  });

  it("unpicking one chat disconnects only it and keeps its messages", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId, m.swimId]));
    await ingest(m.session, msg(m.swimJid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId]));
    const chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.find((c) => c.id === m.swimId)).toMatchObject({ picked: false, messageCount: 1 });
    expect(chats.find((c) => c.id === m.swimId)?.disconnectedAt).toBeInstanceOf(Date);
    expect(chats.find((c) => c.id === m.classId)?.disconnectedAt).toBeNull();
    expect(await ingest(m.session, msg(m.swimJid))).toBe(false);
  });

  it("delete erases one chat's messages, or all, and keeps nothing of an unpicked chat", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId, m.swimId]));
    await ingest(m.session, msg(m.classJid));
    await ingest(m.session, msg(m.swimJid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId]));

    expect(await withUser(db, m.maya, (tx) => ownWaForget(tx, m.swimId))).toBe(1);
    let chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.some((c) => c.id === m.swimId)).toBe(false);

    await expect(withUser(db, m.ravi, (tx) => ownWaForget(tx, m.classId))).rejects.toEqual(
      new OwnWaError("unknown_chat"),
    );
    expect(await withUser(db, m.maya, (tx) => ownWaForget(tx, null))).toBe(1);
    chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.map((c) => c.name)).toEqual(["Class 3B parents"]); // still picked, nothing kept
    expect(chats[0]).toMatchObject({ messageCount: 0 });
    expect(await withSystem(db, (tx) => gwOwnWaResume(tx, m.session))).toEqual([]);
  });

  it("a logout from the phone (401) is an unlink", async () => {
    const m = await linkedMaya();
    await withSystem(db, (tx) => gwOwnWaAuthSet(tx, m.session, new Map([["creds", "ct"]])));
    expect(await withSystem(db, (tx) => gwOwnWaEnded(tx, m.session, "logged_out"))).toBe(true);
    expect((await withSystem(db, (tx) => gwOwnWaAuthGet(tx, m.session, ["creds"]))).size).toBe(0);
    expect(await withUser(db, m.maya, (tx) => ownWaState(tx))).toMatchObject({
      status: "ended",
      endReason: "logged_out",
    });
  });
});

describe("retention (ADR-0029 §8)", () => {
  it("deletes old messages, picked or disconnected, and keeps the cursor", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId, m.swimId]));
    const old = new Date("2000-01-01T00:00:00Z");
    await ingest(m.session, msg(m.classJid, { sentAt: old }));
    const swimOld = msg(m.swimJid, { sentAt: old });
    await ingest(m.session, swimOld);
    await ingest(m.session, msg(m.classJid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId])); // swim disconnected

    expect(await withSystem(db, (tx) => gwOwnWaPurge(tx, 60))).toBeGreaterThanOrEqual(2);
    const chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.find((c) => c.id === m.classId)?.messageCount).toBe(1);
    expect(chats.find((c) => c.id === m.swimId)?.messageCount).toBe(0);

    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, [m.classId, m.swimId]));
    const resume = await withSystem(db, (tx) => gwOwnWaResume(tx, m.session));
    expect(resume.find((r) => r.jid === m.swimJid)?.cursorId).toBe(swimOld.waId);
  });

  it("ends pairings nobody finished", async () => {
    const f = await family();
    const session = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, "qr"));
    await seed(adminUrl, [
      [
        "update app.own_wa_links set requested_at = now() - interval '10 minutes' where session_id = $1",
        [session],
      ],
    ]);
    await withSystem(db, (tx) => gwOwnWaPurge(tx, 60));
    expect(await withUser(db, f.maya, (tx) => ownWaState(tx))).toMatchObject({
      status: "ended",
      endReason: "pair_expired",
    });
  });
});
