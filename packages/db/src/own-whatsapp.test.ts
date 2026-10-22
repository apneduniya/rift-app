import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  createHouseholdInvite,
  leaveMyFamily,
  redeemHouseholdInvite,
  removeHouseholdMember,
} from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import {
  gwOwnWaAuthGet,
  gwOwnWaAuthKeyGet,
  gwOwnWaAuthKeySet,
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

describe("own WhatsApp tables (ADR-0030)", () => {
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

describe("linking (ADR-0030 §1, §4)", () => {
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

describe("allowlist (ADR-0030 §1, §5)", () => {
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

describe("unlink, relink, delete (ADR-0030 §7)", () => {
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

describe("retention (ADR-0030 §8)", () => {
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

/** One row through the superuser (tests read tables the app role can't). */
async function adminRow<T>(query: string, values: unknown[]): Promise<T | undefined> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return (await client.query(query, values)).rows[0] as T | undefined;
  } finally {
    await client.end();
  }
}

const memberIdOf = async (userId: string) =>
  (
    await adminRow<{ id: string }>("select id from app.household_members where user_id = $1", [
      userId,
    ])
  )?.id ?? "";

/** A linked session for `userId` (a parent with a verified `number`). */
async function linkOwn(userId: string, number: string): Promise<string> {
  const session = await withUser(db, userId, (tx) => ownWaRequestLink(tx, "qr"));
  expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, session, number))).toBe("linked");
  return session;
}

/** Ravi (co-admin) linked, the class group picked, one message stored, keys written. */
async function linkedRavi() {
  const f = await family();
  const session = await linkOwn(f.ravi, f.raviNumber);
  const classJid = groupJid();
  await withSystem(db, (tx) =>
    gwOwnWaChatsSync(tx, session, [{ jid: classJid, name: "Class 3B parents", size: 38 }]),
  );
  const [chat] = await withUser(db, f.ravi, (tx) => ownWaChatsMine(tx));
  await withUser(db, f.ravi, (tx) => ownWaSetPicked(tx, [chat?.id ?? ""]));
  await withSystem(db, (tx) => gwOwnWaAuthSet(tx, session, new Map([["creds", "ct"]])));
  const kept = msg(classJid, { sentAt: new Date(Date.now() - 60_000) });
  expect(await ingest(session, kept)).toBe(true);
  return { ...f, session, classJid, kept };
}

/** Ended exactly as an unlink, for `reason`: keys gone, chat disconnected, messages and cursor kept. */
async function expectEndedLikeUnlink(
  r: { ravi: string; session: string; classJid: string; kept: OwnWaIngest },
  reason: string,
) {
  expect(await withUser(db, r.ravi, (tx) => ownWaState(tx))).toMatchObject({
    status: "ended",
    endReason: reason,
  });
  expect((await withSystem(db, (tx) => gwOwnWaAuthGet(tx, r.session, ["creds"]))).size).toBe(0);
  expect(
    (await withSystem(db, (tx) => gwOwnWaSessions(tx))).some((s) => s.sessionId === r.session),
  ).toBe(false);
  expect(
    await withSystem(db, (tx) => gwOwnWaAuthSet(tx, r.session, new Map([["creds", "x"]]))),
  ).toBe(false);
  expect(await ingest(r.session, msg(r.classJid))).toBe(false);
  const chat = await adminRow<{
    picked: boolean;
    disconnected_at: Date | null;
    cursor_id: string | null;
    gap_from: Date | null;
    n: string;
  }>(
    `select c.picked, c.disconnected_at, c.cursor_id, c.gap_from,
            (select count(*) from app.own_wa_messages m where m.chat_id = c.id) as n
     from app.own_wa_chats c where c.user_id = $1 and c.jid = $2`,
    [r.ravi, r.classJid],
  );
  expect(chat).toMatchObject({ picked: true, cursor_id: r.kept.waId, n: "1" });
  expect(chat?.disconnected_at).toBeInstanceOf(Date);
  expect(chat?.gap_from).toBeInstanceOf(Date);
  const audit = await adminRow<{ data: unknown }>(
    `select data from app.audit_events where user_id = $1 and type = 'own_wa.unlinked'
     order by id desc limit 1`,
    [r.ravi],
  );
  expect(audit?.data).toEqual({ reason });
}

async function inviteTo(admin: string, role: "child" | "co_admin"): Promise<string> {
  const hash = `${uuidv7()}${uuidv7()}`;
  await withUser(db, admin, (tx) =>
    createHouseholdInvite(tx, {
      id: uuidv7(),
      tokenHash: hash,
      role,
      inviteeName: "Kiran",
      memberId: null,
      ttlSeconds: 3600,
    }),
  );
  return hash;
}

/** Someone alone in a family of their own (so its admin), with a linked WhatsApp. */
async function loneLinkedParent(name: string) {
  const who = await seedUser(adminUrl, name);
  await withUser(db, who, (tx) => ensureMyHousehold(tx));
  const session = await linkOwn(who, await verify(who));
  return { who, session };
}

describe("leaving or being removed ends the link (ADR-0030 §1, §7)", () => {
  it("a co-admin who leaves: unlinked as `left_household`, messages kept, can't relink", async () => {
    const r = await linkedRavi();
    expect((await withUser(db, r.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    await expectEndedLikeUnlink(r, "left_household");
    await expect(withUser(db, r.ravi, (tx) => ownWaRequestLink(tx, "qr"))).rejects.toEqual(
      new OwnWaError("not_allowed"),
    );
    // What was kept still ages out at 60 days.
    await seed(adminUrl, [
      ["update app.own_wa_messages set sent_at = '2000-01-01' where user_id = $1", [r.ravi]],
    ]);
    await withSystem(db, (tx) => gwOwnWaPurge(tx, 60));
    expect(
      await adminRow("select count(*) as n from app.own_wa_messages where user_id = $1", [r.ravi]),
    ).toEqual({ n: "0" });
  });

  it("a co-admin removed by the admin: unlinked as `removed`, can't relink", async () => {
    const r = await linkedRavi();
    const member = await memberIdOf(r.ravi);
    expect((await withUser(db, r.maya, (tx) => removeHouseholdMember(tx, member))).ok).toBe(true);
    await expectEndedLikeUnlink(r, "removed");
    await expect(withUser(db, r.ravi, (tx) => ownWaRequestLink(tx, "code"))).rejects.toEqual(
      new OwnWaError("not_allowed"),
    );
  });

  it("an admin who hands over and leaves is unlinked; the new admin's link stays", async () => {
    const r = await linkedRavi();
    await linkOwn(r.maya, r.mayaNumber);
    const raviMember = await memberIdOf(r.ravi);
    expect((await withUser(db, r.maya, (tx) => leaveMyFamily(tx, raviMember))).outcome).toBe(
      "left",
    );
    expect(await withUser(db, r.maya, (tx) => ownWaState(tx))).toMatchObject({
      status: "ended",
      endReason: "left_household",
    });
    expect(await withUser(db, r.ravi, (tx) => ownWaState(tx))).toMatchObject({ status: "linked" });
  });

  it("an admin alone who closes the family is unlinked as `left_household`", async () => {
    const lone = await loneLinkedParent("Lone");
    expect((await withUser(db, lone.who, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    expect(await withUser(db, lone.who, (tx) => ownWaState(tx))).toMatchObject({
      status: "ended",
      endReason: "left_household",
    });
  });

  it("joining another family as a child ends a lone parent's link; as co-admin it stays", async () => {
    const host = await seedUser(adminUrl, "Host");
    await withUser(db, host, (tx) => ensureMyHousehold(tx));
    const child = await loneLinkedParent("Kiran");
    const asChild = await inviteTo(host, "child");
    expect(
      (await withUser(db, child.who, (tx) => redeemHouseholdInvite(tx, asChild))).outcome,
    ).toBe("joined");
    expect(await withUser(db, child.who, (tx) => ownWaState(tx))).toMatchObject({
      status: "ended",
      endReason: "left_household",
    });

    const co = await loneLinkedParent("Lee");
    const asCo = await inviteTo(host, "co_admin");
    expect((await withUser(db, co.who, (tx) => redeemHouseholdInvite(tx, asCo))).outcome).toBe(
      "joined",
    );
    expect(await withUser(db, co.who, (tx) => ownWaState(tx))).toMatchObject({ status: "linked" });
  });
});

/** A lone linked parent with a shared AI plan: everything a redeem could wrongly change. */
async function loneWithPlan(name: string) {
  const lone = await loneLinkedParent(name);
  const member = await adminRow<{ id: string; household_id: string; role: string }>(
    "select id, household_id, role from app.household_members where user_id = $1",
    [lone.who],
  );
  await seed(adminUrl, [
    [
      `insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household)
       values ($1, $2, $3, 'claude', 'connected', true)`,
      [uuidv7(), lone.who, member?.household_id],
    ],
    [
      "insert into app.own_wa_auth (session_id, key, value_ct) values ($1, 'creds', 'ct')",
      [lone.session],
    ],
  ]);
  return { ...lone, member };
}

async function expectUntouched(l: Awaited<ReturnType<typeof loneWithPlan>>) {
  expect(
    await adminRow("select id, household_id, role from app.household_members where user_id = $1", [
      l.who,
    ]),
  ).toEqual(l.member);
  expect(
    await adminRow(
      "select household_id, shared_with_household from app.ai_plans where owner_user_id = $1",
      [l.who],
    ),
  ).toEqual({ household_id: l.member?.household_id, shared_with_household: true });
  expect(
    await adminRow("select status, end_reason from app.own_wa_links where session_id = $1", [
      l.session,
    ]),
  ).toEqual({ status: "linked", end_reason: null });
  expect(
    await adminRow("select count(*) as n from app.own_wa_auth where session_id = $1", [l.session]),
  ).toEqual({ n: "1" });
}

describe("a refused invite changes nothing (redeem_household_invite checks first)", () => {
  it("`role_taken`: the lone parent keeps their family and their link", async () => {
    const host = await seedUser(adminUrl, "Host");
    const household = await withUser(db, host, (tx) => ensureMyHousehold(tx));
    const asCo = await inviteTo(host, "co_admin");
    // The family gets a co-admin after the invite was sent.
    const other = await seedUser(adminUrl, "Dev");
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'co_admin')",
        [uuidv7(), household, other],
      ],
    ]);
    const lone = await loneWithPlan("Lee");
    expect((await withUser(db, lone.who, (tx) => redeemHouseholdInvite(tx, asCo))).outcome).toBe(
      "role_taken",
    );
    await expectUntouched(lone);
  });

  it("`unknown`: a child profile already claimed leaves the lone parent as they were", async () => {
    const host = await seedUser(adminUrl, "Host");
    const household = await withUser(db, host, (tx) => ensureMyHousehold(tx));
    const profile = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Mira')",
        [profile, household],
      ],
    ]);
    const hash = `${uuidv7()}${uuidv7()}`;
    await withUser(db, host, (tx) =>
      createHouseholdInvite(tx, {
        id: uuidv7(),
        tokenHash: hash,
        role: "child",
        inviteeName: "Mira",
        memberId: profile,
        ttlSeconds: 3600,
      }),
    );
    // Someone else claimed the profile meanwhile.
    const claimer = await seedUser(adminUrl, "Mira");
    await seed(adminUrl, [
      [
        "update app.household_members set user_id = $2, role = 'child', display_name = null where id = $1",
        [profile, claimer],
      ],
    ]);
    const lone = await loneWithPlan("Kiran");
    expect((await withUser(db, lone.who, (tx) => redeemHouseholdInvite(tx, hash))).outcome).toBe(
      "unknown",
    );
    await expectUntouched(lone);
  });
});

describe("session data key (ADR-0030 §3)", () => {
  it("one per session, never replaced; gone at unlink and absent from a new pairing", async () => {
    const m = await linkedMaya();
    const key = (session: string) => withSystem(db, (tx) => gwOwnWaAuthKeyGet(tx, session));
    const set = (session: string, k: string) =>
      withSystem(db, (tx) => gwOwnWaAuthKeySet(tx, session, k));
    const first = '{"k":"dev-local","w":"first"}';
    expect(await key(m.session)).toBeNull();
    expect(await set(m.session, first)).toBe(first);
    // A second gateway start racing the first gets the stored key, not its own.
    expect(await set(m.session, '{"k":"dev-local","w":"second"}')).toBe(first);
    expect(await key(m.session)).toBe(first);

    await withUser(db, m.maya, (tx) => ownWaUnlink(tx));
    expect(await key(m.session)).toBeNull();
    expect(await set(m.session, '{"k":"dev-local","w":"late"}')).toBeNull();
    expect(
      await adminRow("select auth_key from app.own_wa_links where session_id = $1", [m.session]),
    ).toEqual({ auth_key: null });

    const next = await withUser(db, m.maya, (tx) => ownWaRequestLink(tx, "qr"));
    expect(await key(next)).toBeNull();
  });
});
