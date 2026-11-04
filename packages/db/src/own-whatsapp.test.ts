import { mkdtemp, readFile, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  createHouseholdInvite,
  leaveMyFamily,
  FAMILY_MAX_ACCOUNTS,
  redeemHouseholdInvite,
  removeHouseholdMember,
} from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { migrationsFolder } from "./migrate.js";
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
  type OwnWaLinkRequest,
  ownWaCanRead,
  ownWaChatsMine,
  ownWaChildren,
  OwnWaError,
  ownWaForget,
  ownWaLinksMine,
  ownWaMessagesForMe,
  ownWaRelink,
  ownWaRequestLink,
  ownWaSetPicked,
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
const DAY = 86_400_000;
const since = () => new Date(Date.now() - DAY);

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

const sessionOf = async (linkId: string) =>
  (
    await adminRow<{ session_id: string }>(
      "select session_id from app.own_wa_links where id = $1",
      [linkId],
    )
  )?.session_id ?? "";

const QR: OwnWaLinkRequest = { method: "qr", whose: "mine" };

/** Maya (admin), Ravi (co-admin), Aarav (child) and Ethan (a child profile, no account). */
async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const ravi = await seedUser(adminUrl, "Ravi");
  const aarav = await seedUser(adminUrl, "Aarav");
  const ethan = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role)
       values ($1, $2, $3, 'co_admin'), ($4, $2, $5, 'child')`,
      [uuidv7(), household, ravi, uuidv7(), aarav],
    ],
    [
      `insert into app.household_members (id, household_id, role, display_name)
       values ($1, $2, 'child_profile', 'Ethan')`,
      [ethan, household],
    ],
  ]);
  return { maya, ravi, aarav, ethan, household, aaravMember: await memberIdOf(aarav) };
}

/** A link by `userId`, paired with account `number`; returns the link and its session. */
async function link(userId: string, number = fakeNumber(), req: OwnWaLinkRequest = QR) {
  const linkId = await withUser(db, userId, (tx) => ownWaRequestLink(tx, req));
  const session = await sessionOf(linkId);
  expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, session, number))).toBe("linked");
  return { linkId, session, number };
}

const linkOf = async (userId: string, linkId: string) =>
  (await withUser(db, userId, (tx) => ownWaLinksMine(tx))).find((l) => l.id === linkId);

/** Lists `names` as the session's groups; returns each group's jid and chat id. */
async function listGroups(userId: string, l: { linkId: string; session: string }, names: string[]) {
  const jids = names.map(() => groupJid());
  await withSystem(db, (tx) =>
    gwOwnWaChatsSync(
      tx,
      l.session,
      names.map((name, i) => ({ jid: jids[i] ?? "", name, size: 10 + i })),
    ),
  );
  const chats = (await withUser(db, userId, (tx) => ownWaChatsMine(tx))).filter(
    (c) => c.linkId === l.linkId,
  );
  return Object.fromEntries(
    names.map((name, i) => [
      name,
      { jid: jids[i] ?? "", id: chats.find((c) => c.name === name)?.id ?? "" },
    ]),
  );
}

/** Maya linked, with three groups listed (none picked). */
async function linkedMaya() {
  const f = await family();
  const l = await link(f.maya);
  const g = await listGroups(f.maya, l, ["Class 3B parents", "Swim squad", "Book club"]);
  return {
    ...f,
    ...l,
    classJid: g["Class 3B parents"]?.jid ?? "",
    swimJid: g["Swim squad"]?.jid ?? "",
    otherJid: g["Book club"]?.jid ?? "",
    classId: g["Class 3B parents"]?.id ?? "",
    swimId: g["Swim squad"]?.id ?? "",
    otherId: g["Book club"]?.id ?? "",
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

const readAll = (userId: string) =>
  withUser(db, userId, (tx) =>
    ownWaMessagesForMe(tx, { chatIds: null, since: since(), limit: 50 }),
  );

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
    for (const call of [
      sql`select app_private.own_wa_end(${maya}::uuid, 'unlinked')`,
      sql`select app_private.own_wa_end_link(${maya}::uuid, 'unlinked')`,
      sql`select app_private.own_wa_end_child(${maya}::uuid)`,
      sql`select app_private.own_wa_visible_links(${maya}::uuid)`,
      sql`select app_private.own_wa_is_parent(${maya}::uuid)`,
      sql`select app_private.own_wa_pairing_number('code', '+6581234567')`,
    ])
      expect(await pgErrorOf(withSystem(db, (tx) => tx.execute(call)))).toMatch(
        /permission denied/,
      );
  });
});

describe("linking any phone (ADR-0030 §1, §4, as amended 2026-10-22)", () => {
  it("only parents link; children may not; no verified number of their own is needed", async () => {
    const f = await family();
    await expect(withUser(db, f.aarav, (tx) => ownWaRequestLink(tx, QR))).rejects.toEqual(
      new OwnWaError("not_allowed"),
    );
    const lone = await seedUser(adminUrl, "Lone");
    await withUser(db, lone, (tx) => ensureMyHousehold(tx));
    expect(await withUser(db, lone, (tx) => ownWaRequestLink(tx, QR))).toMatch(/-/);
  });

  it("links any account, not just the parent's own number", async () => {
    const f = await family();
    const l = await link(f.maya, fakeNumber(), { method: "qr", whose: "other", label: "Work" });
    expect(await linkOf(f.maya, l.linkId)).toMatchObject({
      status: "linked",
      whose: "other",
      label: "Work",
      mine: true,
    });
  });

  it("a pairing code needs a well-formed number, which the gateway sees until linked", async () => {
    const f = await family();
    for (const number of [null, "", "81234567", "+0123456789", "+65 8123 4567", "+1234"])
      await expect(
        withUser(db, f.maya, (tx) =>
          ownWaRequestLink(tx, { method: "code", whose: "mine", number }),
        ),
      ).rejects.toEqual(new OwnWaError("bad_number"));
    const number = fakeNumber();
    const linkId = await withUser(db, f.maya, (tx) =>
      ownWaRequestLink(tx, { method: "code", whose: "mine", number }),
    );
    const row = (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find(
      (s) => s.linkId === linkId,
    );
    expect(row).toMatchObject({ status: "pairing", method: "code", pairingNumber: number });
    // The portal never gets it back.
    expect(JSON.stringify(await withUser(db, f.maya, (tx) => ownWaLinksMine(tx)))).not.toContain(
      number.slice(1),
    );
    const session = row?.sessionId ?? "";
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, session, number))).toBe("linked");
    expect(
      await adminRow("select pairing_number from app.own_wa_links where id = $1", [linkId]),
    ).toEqual({ pairing_number: null });
    // A QR pairing never keeps a number.
    const qr = await withUser(db, f.maya, (tx) =>
      ownWaRequestLink(tx, { method: "qr", whose: "mine", number: fakeNumber() }),
    );
    expect(
      await adminRow("select pairing_number from app.own_wa_links where id = $1", [qr]),
    ).toEqual({ pairing_number: null });
  });

  it("the typed number is cleared when the pairing ends without linking", async () => {
    const f = await family();
    const linkId = await withUser(db, f.maya, (tx) =>
      ownWaRequestLink(tx, { method: "code", whose: "mine", number: fakeNumber() }),
    );
    await withUser(db, f.maya, (tx) => ownWaUnlink(tx, linkId));
    expect(
      await adminRow("select pairing_number from app.own_wa_links where id = $1", [linkId]),
    ).toEqual({ pairing_number: null });
  });

  it("refuses an account already linked and live anywhere in Otie (`already_linked`)", async () => {
    const f = await family();
    const first = await link(f.maya);
    const linkId = await withUser(db, f.ravi, (tx) => ownWaRequestLink(tx, QR));
    const session = await sessionOf(linkId);
    await withSystem(db, (tx) => gwOwnWaAuthSet(tx, session, new Map([["creds", "ct"]])));
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, session, first.number))).toBe(
      "already_linked",
    );
    expect((await withSystem(db, (tx) => gwOwnWaAuthGet(tx, session, ["creds"]))).size).toBe(0);
    expect(await linkOf(f.ravi, linkId)).toMatchObject({
      status: "ended",
      endReason: "already_linked",
    });
    // The same person linking it twice is refused too.
    const again = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, QR));
    expect(
      await withSystem(db, async (tx) => gwOwnWaLinked(tx, await sessionOf(again), first.number)),
    ).toBe("already_linked");
    // Once it is unlinked, it may be linked again (here by Ravi).
    await withUser(db, f.maya, (tx) => ownWaUnlink(tx, first.linkId));
    await link(f.ravi, first.number);
    // A reconnect of the live link is not a second link.
    const live = await link(f.maya);
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, live.session, live.number))).toBe(
      "linked",
    );
  });

  it("shows the pairing QR only to the linker, only while fresh", async () => {
    const f = await family();
    const linkId = await withUser(db, f.maya, (tx) => ownWaRequestLink(tx, QR));
    const session = await sessionOf(linkId);
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, session, {
        qr: "2@fictional-ref",
        code: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    expect(await linkOf(f.maya, linkId)).toMatchObject({
      status: "pairing",
      pairingQr: "2@fictional-ref",
    });
    expect(await linkOf(f.ravi, linkId)).toBeUndefined();
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, session, { qr: "2@old", code: null, expiresAt: new Date(Date.now() - 1) }),
    );
    expect((await linkOf(f.maya, linkId))?.pairingQr).toBeNull();
  });

  it("checks whose phone it is: a child of this family, a label of at most 40", async () => {
    const f = await family();
    const other = await family();
    const ask = (req: OwnWaLinkRequest) => withUser(db, f.maya, (tx) => ownWaRequestLink(tx, req));
    await expect(ask({ method: "qr", whose: "child" })).rejects.toEqual(
      new OwnWaError("unknown_child"),
    );
    await expect(
      ask({ method: "qr", whose: "child", childMemberId: other.aaravMember }),
    ).rejects.toEqual(new OwnWaError("unknown_child"));
    await expect(
      ask({ method: "qr", whose: "child", childMemberId: await memberIdOf(f.ravi) }),
    ).rejects.toEqual(new OwnWaError("unknown_child"));
    await expect(
      ask({ method: "qr", whose: "mine", childMemberId: f.aaravMember }),
    ).rejects.toEqual(new OwnWaError("unknown_child"));
    await expect(ask({ method: "qr", whose: "other", label: "x".repeat(41) })).rejects.toEqual(
      new OwnWaError("bad_label"),
    );
    await expect(ask({ method: "qr", whose: "someone" as "other" })).rejects.toEqual(
      new OwnWaError("bad_whose"),
    );
    // A child profile (no account) is a child too; a blank label is no label.
    const ethan = await ask({ method: "qr", whose: "child", childMemberId: f.ethan, label: "  " });
    expect(await linkOf(f.maya, ethan)).toMatchObject({
      whose: "child",
      childName: "Ethan",
      label: null,
    });
    expect((await withUser(db, f.maya, (tx) => ownWaChildren(tx))).map((c) => c.name)).toEqual([
      "Aarav",
      "Ethan",
    ]);
    expect(await withUser(db, f.aarav, (tx) => ownWaChildren(tx))).toEqual([]);
  });

  it("lists only groups, never ones the Otie number is already in", async () => {
    const f = await family();
    const l = await link(f.maya);
    const otieGroup = groupJid();
    await seed(adminUrl, [
      [
        "insert into app.chat_groups (id, external_id, name) values ($1, $2, 'Family')",
        [uuidv7(), otieGroup],
      ],
    ]);
    const n = await withSystem(db, (tx) =>
      gwOwnWaChatsSync(tx, l.session, [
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

describe("many phones per parent", () => {
  it("each link has its own session, groups, cursors and allowlist", async () => {
    const f = await family();
    const own = await link(f.maya);
    const work = await link(f.maya, fakeNumber(), { method: "qr", whose: "other", label: "Work" });
    const third = await link(f.maya, fakeNumber(), { method: "qr", whose: "other" });
    expect(new Set([own.session, work.session, third.session]).size).toBe(3);
    expect((await withUser(db, f.maya, (tx) => ownWaLinksMine(tx))).map((l) => l.id)).toEqual([
      own.linkId,
      work.linkId,
      third.linkId,
    ]);
    // The same class group on two phones is two chats.
    const shared = groupJid();
    for (const l of [own, work])
      await withSystem(db, (tx) =>
        gwOwnWaChatsSync(tx, l.session, [{ jid: shared, name: "Class 3B parents", size: 30 }]),
      );
    const chats = await withUser(db, f.maya, (tx) => ownWaChatsMine(tx));
    const ownChat = chats.find((c) => c.linkId === own.linkId)?.id ?? "";
    const workChat = chats.find((c) => c.linkId === work.linkId)?.id ?? "";
    expect(ownChat).not.toBe(workChat);
    await withUser(db, f.maya, (tx) => ownWaSetPicked(tx, own.linkId, [ownChat]));
    // Picked on one phone only: the other phone's session may not store it.
    expect(await withSystem(db, (tx) => gwOwnWaPicked(tx, own.session))).toEqual(new Set([shared]));
    expect(await withSystem(db, (tx) => gwOwnWaPicked(tx, work.session))).toEqual(new Set());
    expect(await ingest(own.session, msg(shared))).toBe(true);
    expect(await ingest(work.session, msg(shared))).toBe(false);
    // A chat can't be picked through another link.
    await expect(
      withUser(db, f.maya, (tx) => ownWaSetPicked(tx, work.linkId, [ownChat])),
    ).rejects.toEqual(new OwnWaError("unknown_chat"));
    const rows = await readAll(f.maya);
    expect(rows.map((r) => r.linkId)).toEqual([own.linkId]);
  });

  it("unlinking one phone leaves the others live", async () => {
    const f = await family();
    const a = await link(f.maya);
    const b = await link(f.maya);
    expect(await withUser(db, f.maya, (tx) => ownWaUnlink(tx, a.linkId))).toBe(a.session);
    expect(await linkOf(f.maya, a.linkId)).toMatchObject({
      status: "ended",
      endReason: "unlinked",
    });
    expect(await linkOf(f.maya, b.linkId)).toMatchObject({ status: "linked" });
    const live = (await withSystem(db, (tx) => gwOwnWaSessions(tx))).map((s) => s.sessionId);
    expect(live).toContain(b.session);
    expect(live).not.toContain(a.session);
  });
});

/** Aarav's phone, linked by Maya, its class group picked with one message stored. */
async function childPhone() {
  const f = await family();
  const l = await link(f.maya, fakeNumber(), {
    method: "qr",
    whose: "child",
    childMemberId: f.aaravMember,
    label: "Aarav's phone",
  });
  const g = await listGroups(f.maya, l, ["Sec 2 class", "Football"]);
  const cls = g["Sec 2 class"] ?? { jid: "", id: "" };
  await withUser(db, f.maya, (tx) => ownWaSetPicked(tx, l.linkId, [cls.id]));
  expect(await ingest(l.session, msg(cls.jid, { text: "Science test on Monday" }))).toBe(true);
  return { ...f, ...l, cls, football: g["Football"] ?? { jid: "", id: "" } };
}

describe("child phones are shared with both parents; children never read", () => {
  it("the other parent sees it, reads it, picks its groups, unlinks and deletes; can't relink", async () => {
    const c = await childPhone();
    expect(await linkOf(c.ravi, c.linkId)).toMatchObject({
      whose: "child",
      childName: "Aarav",
      label: "Aarav's phone",
      mine: false,
      linkedBy: "Maya",
      status: "linked",
      pairingQr: null,
    });
    expect((await readAll(c.ravi)).map((m) => m.text)).toEqual(["Science test on Monday"]);
    expect(await withUser(db, c.ravi, (tx) => ownWaCanRead(tx))).toBe(true);
    expect(
      await withUser(db, c.ravi, (tx) => ownWaSetPicked(tx, c.linkId, [c.cls.id, c.football.id])),
    ).toBe(2);
    await expect(withUser(db, c.ravi, (tx) => ownWaRelink(tx, c.linkId, "qr"))).rejects.toEqual(
      new OwnWaError("unknown_link"),
    );
    expect(await withUser(db, c.ravi, (tx) => ownWaForget(tx, c.linkId, c.cls.id))).toBe(1);
    expect(await withUser(db, c.ravi, (tx) => ownWaUnlink(tx, c.linkId))).toBe(c.session);
    expect(await linkOf(c.maya, c.linkId)).toMatchObject({
      status: "ended",
      endReason: "unlinked",
    });
  });

  it("the child (and any other child) sees and reads nothing, and can't manage it", async () => {
    const c = await childPhone();
    expect(await withUser(db, c.aarav, (tx) => ownWaLinksMine(tx))).toEqual([]);
    expect(await withUser(db, c.aarav, (tx) => ownWaChatsMine(tx))).toEqual([]);
    expect(await readAll(c.aarav)).toEqual([]);
    expect(await withUser(db, c.aarav, (tx) => ownWaCanRead(tx))).toBe(false);
    await expect(
      withUser(db, c.aarav, (tx) => ownWaSetPicked(tx, c.linkId, [c.cls.id])),
    ).rejects.toEqual(new OwnWaError("not_allowed"));
    for (const run of [
      () => withUser(db, c.aarav, (tx) => ownWaSetPicked(tx, c.linkId, [])),
      () => withUser(db, c.aarav, (tx) => ownWaUnlink(tx, c.linkId)),
      () => withUser(db, c.aarav, (tx) => ownWaForget(tx, c.linkId, null)),
    ])
      await expect(run()).rejects.toEqual(new OwnWaError("unknown_link"));
  });

  it("a parent of another family sees nothing of it", async () => {
    const c = await childPhone();
    const other = await family();
    expect(await linkOf(other.maya, c.linkId)).toBeUndefined();
    expect(await readAll(other.maya)).toEqual([]);
    await expect(withUser(db, other.maya, (tx) => ownWaUnlink(tx, c.linkId))).rejects.toEqual(
      new OwnWaError("unknown_link"),
    );
  });

  it("a `mine` (or `other`) link stays private to the parent who linked it", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId]));
    await ingest(m.session, msg(m.classJid, { text: "Concert moved to Thursday" }));
    const mine = await readAll(m.maya);
    expect(mine.map((x) => x.text)).toEqual(["Concert moved to Thursday"]);
    expect(mine[0]).toMatchObject({ chatName: "Class 3B parents", sender: "Priya", picked: true });
    expect(await readAll(m.ravi)).toEqual([]);
    expect(await linkOf(m.ravi, m.linkId)).toBeUndefined();
    expect(await withUser(db, m.ravi, (tx) => ownWaChatsMine(tx))).toEqual([]);
    for (const run of [
      () => withUser(db, m.ravi, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId])),
      () => withUser(db, m.ravi, (tx) => ownWaUnlink(tx, m.linkId)),
      () => withUser(db, m.ravi, (tx) => ownWaForget(tx, m.linkId, m.classId)),
    ])
      await expect(run()).rejects.toEqual(new OwnWaError("unknown_link"));
    expect(
      await withSystem(db, (tx) =>
        ownWaMessagesForMe(tx, { chatIds: null, since: since(), limit: 50 }),
      ),
    ).toEqual([]);
  });

  it("the child leaving or being removed ends their phone's links (`child_left`)", async () => {
    const c = await childPhone();
    const ethan = await link(c.ravi, fakeNumber(), {
      method: "qr",
      whose: "child",
      childMemberId: c.ethan,
    });
    const own = await link(c.maya);
    expect((await withUser(db, c.maya, (tx) => removeHouseholdMember(tx, c.aaravMember))).ok).toBe(
      true,
    );
    expect(await linkOf(c.maya, c.linkId)).toMatchObject({
      status: "ended",
      endReason: "child_left",
      childName: null,
    });
    expect(await linkOf(c.maya, own.linkId)).toMatchObject({ status: "linked" });
    // Both parents still see what it saved, and may delete it; nobody relinks it.
    expect((await readAll(c.ravi)).map((m) => m.text)).toEqual(["Science test on Monday"]);
    await expect(withUser(db, c.maya, (tx) => ownWaRelink(tx, c.linkId, "qr"))).rejects.toEqual(
      new OwnWaError("unknown_child"),
    );
    // A child profile removed: its phone's link ends too.
    expect((await withUser(db, c.maya, (tx) => removeHouseholdMember(tx, c.ethan))).ok).toBe(true);
    expect(await linkOf(c.ravi, ethan.linkId)).toMatchObject({
      status: "ended",
      endReason: "child_left",
    });
  });
});

describe("allowlist (ADR-0030 §1, §5)", () => {
  it("stores nothing until a group is picked, then only picked groups, once each", async () => {
    const m = await linkedMaya();
    expect(await ingest(m.session, msg(m.classJid))).toBe(false);
    expect(await withSystem(db, (tx) => gwOwnWaPicked(tx, m.session))).toEqual(new Set());

    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId]));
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

  it("delete for everyone removes the stored copy; an edit replaces it", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId]));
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
    const left = await withUser(db, m.maya, (tx) =>
      ownWaMessagesForMe(tx, { chatIds: [m.classId], since: since(), limit: 50 }),
    );
    expect(left.map((x) => x.text)).toEqual(["second, edited"]);
  });
});

describe("unlink, relink, delete (ADR-0030 §7)", () => {
  it("unlink wipes the keys, keeps messages and picks, and marks chats disconnected", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId, m.swimId]));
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
    await ingest(m.session, msg(m.classJid, { sentAt: new Date(Date.now() - 60_000) }));

    expect(await withUser(db, m.maya, (tx) => ownWaUnlink(tx, m.linkId))).toBe(m.session);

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
    const stored = await readAll(m.maya);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.disconnectedAt).toBeInstanceOf(Date);
  });

  it("relink re-pairs that link: new session, picks resume from the cursor, gap, no duplicates", async () => {
    const m = await linkedMaya();
    const other = await link(m.maya);
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId]));
    const before = msg(m.classJid, { sentAt: new Date(Date.now() - 3_600_000) });
    await ingest(m.session, before);
    await withUser(db, m.maya, (tx) => ownWaUnlink(tx, m.linkId));
    await withSystem(db, (tx) => gwOwnWaAuthKeySet(tx, m.session, '{"k":"dev-local","w":"old"}'));

    const number = fakeNumber();
    expect(await withUser(db, m.maya, (tx) => ownWaRelink(tx, m.linkId, "code", number))).toBe(
      m.linkId,
    );
    const next = await sessionOf(m.linkId);
    expect(next).not.toBe(m.session);
    expect(await withSystem(db, (tx) => gwOwnWaAuthKeyGet(tx, next))).toBeNull();
    expect(
      (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.sessionId === next),
    ).toMatchObject({ linkId: m.linkId, method: "code", pairingNumber: number });
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, next, m.number))).toBe("linked");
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
    // The other phone was never touched.
    expect(await linkOf(m.maya, other.linkId)).toMatchObject({ status: "linked" });
    // Only the linker relinks, and only their own link.
    await expect(withUser(db, m.ravi, (tx) => ownWaRelink(tx, m.linkId, "qr"))).rejects.toEqual(
      new OwnWaError("unknown_link"),
    );
    await expect(
      withUser(db, m.maya, (tx) => ownWaRelink(tx, m.linkId, "code", "12345")),
    ).rejects.toEqual(new OwnWaError("bad_number"));
  });

  it("unpicking one chat disconnects only it and keeps its messages", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId, m.swimId]));
    await ingest(m.session, msg(m.swimJid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId]));
    const chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.find((c) => c.id === m.swimId)).toMatchObject({ picked: false, messageCount: 1 });
    expect(chats.find((c) => c.id === m.swimId)?.disconnectedAt).toBeInstanceOf(Date);
    expect(chats.find((c) => c.id === m.classId)?.disconnectedAt).toBeNull();
    expect(await ingest(m.session, msg(m.swimJid))).toBe(false);
  });

  it("delete erases one chat's messages, or all of one phone's, and nothing of another", async () => {
    const m = await linkedMaya();
    const work = await link(m.maya);
    const workGroups = await listGroups(m.maya, work, ["Office"]);
    const office = workGroups["Office"] ?? { jid: "", id: "" };
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, work.linkId, [office.id]));
    await ingest(work.session, msg(office.jid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId, m.swimId]));
    await ingest(m.session, msg(m.classJid));
    await ingest(m.session, msg(m.swimJid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId]));

    expect(await withUser(db, m.maya, (tx) => ownWaForget(tx, m.linkId, m.swimId))).toBe(1);
    let chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.some((c) => c.id === m.swimId)).toBe(false);
    await expect(
      withUser(db, m.maya, (tx) => ownWaForget(tx, work.linkId, m.classId)),
    ).rejects.toEqual(new OwnWaError("unknown_chat"));

    expect(await withUser(db, m.maya, (tx) => ownWaForget(tx, m.linkId, null))).toBe(1);
    chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.filter((c) => c.linkId === m.linkId).map((c) => c.name)).toEqual([
      "Class 3B parents",
    ]); // still picked, nothing kept
    expect(chats.find((c) => c.id === office.id)).toMatchObject({ messageCount: 1 });
    expect(await withSystem(db, (tx) => gwOwnWaResume(tx, m.session))).toEqual([]);
    // A live link stays after "delete all"; an ended one goes with its data.
    expect(await linkOf(m.maya, m.linkId)).toMatchObject({ status: "linked" });
    await withUser(db, m.maya, (tx) => ownWaUnlink(tx, work.linkId));
    expect(await withUser(db, m.maya, (tx) => ownWaForget(tx, work.linkId, null))).toBe(1);
    expect(await linkOf(m.maya, work.linkId)).toBeUndefined();
    expect(await adminRow("select id from app.own_wa_links where id = $1", [work.linkId])).toBe(
      undefined,
    );
  });

  it("a logout from the phone (401) is an unlink", async () => {
    const m = await linkedMaya();
    await withSystem(db, (tx) => gwOwnWaAuthSet(tx, m.session, new Map([["creds", "ct"]])));
    expect(await withSystem(db, (tx) => gwOwnWaEnded(tx, m.session, "logged_out"))).toBe(true);
    expect((await withSystem(db, (tx) => gwOwnWaAuthGet(tx, m.session, ["creds"]))).size).toBe(0);
    expect(await linkOf(m.maya, m.linkId)).toMatchObject({
      status: "ended",
      endReason: "logged_out",
    });
  });
});

describe("retention (ADR-0030 §8)", () => {
  it("deletes old messages, picked or disconnected, and keeps the cursor", async () => {
    const m = await linkedMaya();
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId, m.swimId]));
    const old = new Date("2000-01-01T00:00:00Z");
    await ingest(m.session, msg(m.classJid, { sentAt: old }));
    const swimOld = msg(m.swimJid, { sentAt: old });
    await ingest(m.session, swimOld);
    await ingest(m.session, msg(m.classJid));
    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId])); // swim disconnected

    expect(await withSystem(db, (tx) => gwOwnWaPurge(tx, 60))).toBeGreaterThanOrEqual(2);
    const chats = await withUser(db, m.maya, (tx) => ownWaChatsMine(tx));
    expect(chats.find((c) => c.id === m.classId)?.messageCount).toBe(1);
    expect(chats.find((c) => c.id === m.swimId)?.messageCount).toBe(0);

    await withUser(db, m.maya, (tx) => ownWaSetPicked(tx, m.linkId, [m.classId, m.swimId]));
    const resume = await withSystem(db, (tx) => gwOwnWaResume(tx, m.session));
    expect(resume.find((r) => r.jid === m.swimJid)?.cursorId).toBe(swimOld.waId);
  });

  it("ends pairings nobody finished, and clears their typed number", async () => {
    const f = await family();
    const linkId = await withUser(db, f.maya, (tx) =>
      ownWaRequestLink(tx, { method: "code", whose: "mine", number: fakeNumber() }),
    );
    await seed(adminUrl, [
      [
        "update app.own_wa_links set requested_at = now() - interval '10 minutes' where id = $1",
        [linkId],
      ],
    ]);
    await withSystem(db, (tx) => gwOwnWaPurge(tx, 60));
    expect(await linkOf(f.maya, linkId)).toMatchObject({
      status: "ended",
      endReason: "pair_expired",
    });
    expect(
      await adminRow("select pairing_number from app.own_wa_links where id = $1", [linkId]),
    ).toEqual({ pairing_number: null });
  });
});

/** Ravi (co-admin) linked, the class group picked, one message stored, keys written. */
async function linkedRavi() {
  const f = await family();
  const l = await link(f.ravi);
  const g = await listGroups(f.ravi, l, ["Class 3B parents"]);
  const cls = g["Class 3B parents"] ?? { jid: "", id: "" };
  await withUser(db, f.ravi, (tx) => ownWaSetPicked(tx, l.linkId, [cls.id]));
  await withSystem(db, (tx) => gwOwnWaAuthSet(tx, l.session, new Map([["creds", "ct"]])));
  const kept = msg(cls.jid, { sentAt: new Date(Date.now() - 60_000) });
  expect(await ingest(l.session, kept)).toBe(true);
  return { ...f, ...l, classJid: cls.jid, kept };
}

/** Ended exactly as an unlink, for `reason`: keys gone, chat disconnected, messages and cursor kept. */
async function expectEndedLikeUnlink(
  r: { ravi: string; linkId: string; session: string; classJid: string; kept: OwnWaIngest },
  reason: string,
) {
  expect(await linkOf(r.ravi, r.linkId)).toMatchObject({ status: "ended", endReason: reason });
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
     from app.own_wa_chats c where c.link_id = $1 and c.jid = $2`,
    [r.linkId, r.classJid],
  );
  expect(chat).toMatchObject({ picked: true, cursor_id: r.kept.waId, n: "1" });
  expect(chat?.disconnected_at).toBeInstanceOf(Date);
  expect(chat?.gap_from).toBeInstanceOf(Date);
  const audit = await adminRow<{ data: unknown }>(
    `select data from app.audit_events where user_id = $1 and type = 'own_wa.unlinked'
       and data->>'link' = $2
     order by id desc limit 1`,
    [r.ravi, r.linkId],
  );
  expect(audit?.data).toEqual({ reason, link: r.linkId });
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
  const l = await link(who);
  return { who, linkId: l.linkId, session: l.session };
}

describe("leaving or being removed ends the links (ADR-0030 §1, §7)", () => {
  it("a co-admin who leaves: unlinked as `left_household`, messages kept, can't link", async () => {
    const r = await linkedRavi();
    expect((await withUser(db, r.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    await expectEndedLikeUnlink(r, "left_household");
    await expect(withUser(db, r.ravi, (tx) => ownWaRequestLink(tx, QR))).rejects.toEqual(
      new OwnWaError("not_allowed"),
    );
    await expect(withUser(db, r.ravi, (tx) => ownWaRelink(tx, r.linkId, "qr"))).rejects.toEqual(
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

  it("after leaving, a family of their own lets them relink; picked groups resume from the cursor", async () => {
    const r = await linkedRavi();
    expect((await withUser(db, r.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    await withUser(db, r.ravi, (tx) => ensureMyHousehold(tx));
    expect(await withUser(db, r.ravi, (tx) => ownWaRelink(tx, r.linkId, "qr"))).toBe(r.linkId);
    const next = await sessionOf(r.linkId);
    expect(next).not.toBe(r.session);
    expect(await withSystem(db, (tx) => gwOwnWaLinked(tx, next, r.number))).toBe("linked");
    expect(await withSystem(db, (tx) => gwOwnWaResume(tx, next))).toEqual([
      expect.objectContaining({ jid: r.classJid, cursorId: r.kept.waId }),
    ]);
  });

  it("a co-admin removed by the admin: every link of theirs ends as `removed`", async () => {
    const r = await linkedRavi();
    const second = await link(r.ravi, fakeNumber(), {
      method: "qr",
      whose: "child",
      childMemberId: r.aaravMember,
    });
    const member = await memberIdOf(r.ravi);
    expect((await withUser(db, r.maya, (tx) => removeHouseholdMember(tx, member))).ok).toBe(true);
    await expectEndedLikeUnlink(r, "removed");
    // Their child-phone link ends too (their session keys go with them); the other parent still
    // sees it, and may delete what it saved.
    expect(await linkOf(r.maya, second.linkId)).toMatchObject({
      status: "ended",
      endReason: "removed",
      mine: false,
    });
    expect(await withUser(db, r.maya, (tx) => ownWaForget(tx, second.linkId, null))).toBe(0);
  });

  it("an admin who hands over and leaves is unlinked; the new admin's link stays", async () => {
    const r = await linkedRavi();
    const mayas = [await link(r.maya), await link(r.maya)];
    const raviMember = await memberIdOf(r.ravi);
    expect((await withUser(db, r.maya, (tx) => leaveMyFamily(tx, raviMember))).outcome).toBe(
      "left",
    );
    for (const l of mayas)
      expect(await linkOf(r.maya, l.linkId)).toMatchObject({
        status: "ended",
        endReason: "left_household",
      });
    expect(await linkOf(r.ravi, r.linkId)).toMatchObject({ status: "linked" });
  });

  it("an admin alone who closes the family is unlinked as `left_household`", async () => {
    const lone = await loneLinkedParent("Lone");
    expect((await withUser(db, lone.who, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    expect(await linkOf(lone.who, lone.linkId)).toMatchObject({
      status: "ended",
      endReason: "left_household",
    });
  });

  it("joining another family as a child ends a lone parent's links; as co-admin they stay", async () => {
    const host = await seedUser(adminUrl, "Host");
    await withUser(db, host, (tx) => ensureMyHousehold(tx));
    const child = await loneLinkedParent("Kiran");
    const asChild = await inviteTo(host, "child");
    expect(
      (await withUser(db, child.who, (tx) => redeemHouseholdInvite(tx, asChild))).outcome,
    ).toBe("joined");
    expect(await linkOf(child.who, child.linkId)).toMatchObject({
      status: "ended",
      endReason: "left_household",
    });

    const co = await loneLinkedParent("Lee");
    const asCo = await inviteTo(host, "co_admin");
    expect((await withUser(db, co.who, (tx) => redeemHouseholdInvite(tx, asCo))).outcome).toBe(
      "joined",
    );
    expect(await linkOf(co.who, co.linkId)).toMatchObject({ status: "linked" });
  });

  it("a former parent (now a child) still sees their links to delete them, but reads nothing", async () => {
    const host = await seedUser(adminUrl, "Host");
    await withUser(db, host, (tx) => ensureMyHousehold(tx));
    const who = await seedUser(adminUrl, "Kiran");
    await withUser(db, who, (tx) => ensureMyHousehold(tx));
    const l = await link(who);
    const g = await listGroups(who, l, ["Choir"]);
    const choir = g["Choir"] ?? { jid: "", id: "" };
    await withUser(db, who, (tx) => ownWaSetPicked(tx, l.linkId, [choir.id]));
    await ingest(l.session, msg(choir.jid));
    const asChild = await inviteTo(host, "child");
    await withUser(db, who, (tx) => redeemHouseholdInvite(tx, asChild));

    expect(await linkOf(who, l.linkId)).toMatchObject({ status: "ended", mine: true });
    expect(await withUser(db, who, (tx) => ownWaChatsMine(tx))).toEqual([
      expect.objectContaining({ id: choir.id, messageCount: 1 }),
    ]);
    expect(await withUser(db, who, (tx) => ownWaCanRead(tx))).toBe(false);
    expect(await readAll(who)).toEqual([]);
    expect(await withUser(db, who, (tx) => ownWaForget(tx, l.linkId, null))).toBe(1);
    expect(await withUser(db, who, (tx) => ownWaLinksMine(tx))).toEqual([]);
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
  it("`family_full`: the lone parent keeps their family and their link", async () => {
    const host = await seedUser(adminUrl, "Host");
    const household = await withUser(db, host, (tx) => ensureMyHousehold(tx));
    const asCo = await inviteTo(host, "co_admin");
    // The family fills up (ADR-0035: 12 people with an account) after the invite was sent.
    for (let i = 1; i < FAMILY_MAX_ACCOUNTS; i++) {
      const other = await seedUser(adminUrl, `Adult ${i}`);
      await seed(adminUrl, [
        [
          "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'adult')",
          [uuidv7(), household, other],
        ],
      ]);
    }
    const lone = await loneWithPlan("Lee");
    expect((await withUser(db, lone.who, (tx) => redeemHouseholdInvite(tx, asCo))).outcome).toBe(
      "family_full",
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
  it("one per session, never replaced; gone at unlink and absent from a relink", async () => {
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

    await withUser(db, m.maya, (tx) => ownWaUnlink(tx, m.linkId));
    expect(await key(m.session)).toBeNull();
    expect(await set(m.session, '{"k":"dev-local","w":"late"}')).toBeNull();
    expect(
      await adminRow("select auth_key from app.own_wa_links where session_id = $1", [m.session]),
    ).toEqual({ auth_key: null });

    await withUser(db, m.maya, (tx) => ownWaRelink(tx, m.linkId, "qr"));
    expect(await key(await sessionOf(m.linkId))).toBeNull();
  });
});

describe("migration 0102: existing links become `mine`", () => {
  it("one link per person, with their chats, carried over to the new shape", async () => {
    const name = `owa_mig_${uuidv7().replaceAll("-", "").slice(-12)}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin.end();
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const dir = await mkdtemp(join(tmpdir(), "owa-mig-"));
    const mig = new pg.Pool({ connectionString: url.toString(), max: 1 });
    try {
      // Migrations up to 0101 only: the shape before this change.
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
      ) as { entries: { idx: number; tag: string }[] };
      await mkdir(join(dir, "meta"));
      const before = journal.entries.filter((e) => e.idx <= 101);
      await writeFile(
        join(dir, "meta", "_journal.json"),
        JSON.stringify({ ...journal, entries: before }),
      );
      for (const e of before)
        await symlink(join(migrationsFolder, `${e.tag}.sql`), join(dir, `${e.tag}.sql`));
      await migrate(drizzle(mig), { migrationsFolder: dir, migrationsSchema: "drizzle" });

      const [user, household, member, session] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
      const chat = uuidv7();
      for (const [q, v] of [
        ["insert into app.users (id, display_name, time_zone) values ($1, 'Maya', 'UTC')", [user]],
        ["insert into app.households (id, name) values ($1, 'Tan family')", [household]],
        [
          "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'admin')",
          [member, household, user],
        ],
        [
          "insert into app.own_wa_links (user_id, session_id, status, method, linked_at) values ($1, $2, 'linked', 'qr', now())",
          [user, session],
        ],
        [
          "insert into app.own_wa_chats (id, user_id, jid, name, picked) values ($1, $2, '120363000000001@g.us', 'Class 3B parents', true)",
          [chat, user],
        ],
        [
          "insert into app.own_wa_messages (chat_id, user_id, wa_id, sender, text, sent_at) values ($1, $2, 'W1', 'Priya', 'PE kit', now())",
          [chat, user],
        ],
      ] as const)
        await mig.query(q, [...v]);

      await migrate(drizzle(mig), { migrationsFolder, migrationsSchema: "drizzle" });
      const linkRow = (
        await mig.query(
          "select id, whose, household_id, child_member_id, label, status from app.own_wa_links where user_id = $1",
          [user],
        )
      ).rows;
      expect(linkRow).toEqual([
        expect.objectContaining({
          whose: "mine",
          household_id: household,
          child_member_id: null,
          label: null,
          status: "linked",
        }),
      ]);
      const chatRow = (
        await mig.query("select link_id from app.own_wa_chats where id = $1", [chat])
      ).rows[0] as { link_id: string } | undefined;
      expect(chatRow?.link_id).toBe(linkRow[0]?.id);
      expect(
        (
          await mig.query("select count(*) as n from app.own_wa_messages where chat_id = $1", [
            chat,
          ])
        ).rows[0],
      ).toEqual({ n: "1" });
    } finally {
      await mig.end();
      await rm(dir, { recursive: true, force: true });
      const drop = new pg.Client({ connectionString: adminUrl });
      await drop.connect();
      await drop.query(`drop database if exists ${name} with (force)`);
      await drop.end();
    }
  });
});
