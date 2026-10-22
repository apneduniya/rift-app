import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  gwOwnWaAuthSet,
  gwOwnWaChatsSync,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaPairing,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import {
  loadOwnWhatsApp,
  type OwnWhatsAppView,
  ownWhatsAppShown,
  parseAction,
  runOwnWhatsApp,
} from "./own-whatsapp";

/** The portal side of "Your own WhatsApp" (ADR-0030): parents only, default none, no keys. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
afterEach(() => vi.unstubAllEnvs());

/** Fictional numbers in the unassigned +999 range. */
const fakeNumber = () => `+9990${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const groupJid = () => `1203630${Math.floor(Math.random() * 1e9)}@g.us`;

let maya = "";
let kid = "";
let number = "";

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya");
  kid = await seedUser(adminUrl, "Kid");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  number = fakeNumber();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'child')",
      [household, kid],
    ],
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), maya, number],
    ],
  ]);
});

describe("Your own WhatsApp on the portal", () => {
  it("starts unlinked with no groups; children can't link", async () => {
    expect(await loadOwnWhatsApp(db, maya)).toMatchObject({
      enabled: true,
      canLink: true,
      status: "none",
      chats: [],
    });
    expect((await loadOwnWhatsApp(db, kid)).canLink).toBe(false);
    expect(await runOwnWhatsApp(db, kid, { action: "link", method: "qr" })).toEqual({
      ok: false,
      reason: "not_allowed",
    });
  });

  it("pairs by QR, lists groups, picks, unlinks keeping messages, and deletes on request", async () => {
    expect(await runOwnWhatsApp(db, maya, { action: "link", method: "qr" })).toEqual({ ok: true });
    const [row] = (
      await withUser(db, maya, (tx) => tx.execute("select * from app_private.own_wa_state()"))
    ).rows;
    expect(row?.["status"]).toBe("pairing");
    // The gateway's side, as the session manager does it.
    const session = (
      await withSystem(db, (tx) =>
        tx.execute("select session_id from app_private.gw_own_wa_sessions()"),
      )
    ).rows
      .map((r) => r["session_id"] as string)
      .at(-1) as string;
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, session, {
        qr: "2@fictional",
        code: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    const pairing = await loadOwnWhatsApp(db, maya);
    expect(pairing.qrSvg).toMatch(/^<svg/);

    await withSystem(db, (tx) => gwOwnWaLinked(tx, session, number));
    await withSystem(db, (tx) =>
      gwOwnWaAuthSet(tx, session, new Map([["creds", "SECRET-ENVELOPE"]])),
    );
    const jid = groupJid();
    await withSystem(db, (tx) =>
      gwOwnWaChatsSync(tx, session, [{ jid, name: "Class 3B parents", size: 30 }]),
    );
    const linked = await loadOwnWhatsApp(db, maya);
    expect(linked).toMatchObject({ status: "linked", qrSvg: null });
    expect(linked.chats).toEqual([
      expect.objectContaining({ name: "Class 3B parents", picked: false }),
    ]);
    expect(JSON.stringify(linked)).not.toContain("SECRET-ENVELOPE");

    const chatId = linked.chats[0]?.id ?? "";
    expect(await runOwnWhatsApp(db, maya, { action: "pick", chatIds: [chatId] })).toEqual({
      ok: true,
      picked: 1,
    });
    await withSystem(db, (tx) =>
      gwOwnWaIngest(tx, session, {
        jid,
        waId: "W1",
        sender: "Priya",
        fromMe: false,
        text: "PE kit Friday",
        sentAt: new Date(),
      }),
    );

    expect(await runOwnWhatsApp(db, maya, { action: "unlink" })).toEqual({ ok: true });
    const after = await loadOwnWhatsApp(db, maya);
    expect(after).toMatchObject({ status: "ended", endReason: "unlinked" });
    expect(after.chats[0]).toMatchObject({ savedMessages: 1, picked: true });
    expect(after.chats[0]?.disconnectedAt).not.toBeNull();

    expect(await runOwnWhatsApp(db, maya, { action: "delete", chatId: null })).toEqual({
      ok: true,
      deleted: 1,
    });
    expect((await loadOwnWhatsApp(db, maya)).chats[0]?.savedMessages).toBe(0);
  });

  it("the kill switch pauses linking and picking, never unlink or delete", async () => {
    vi.stubEnv("OWN_WA_READ", "0");
    expect((await loadOwnWhatsApp(db, maya)).enabled).toBe(false);
    expect(await runOwnWhatsApp(db, maya, { action: "link", method: "code" })).toEqual({
      ok: false,
      reason: "paused",
    });
    expect((await runOwnWhatsApp(db, maya, { action: "unlink" })).ok).toBe(true);
    expect((await runOwnWhatsApp(db, maya, { action: "delete", chatId: null })).ok).toBe(true);
  });

  it("shows on Connections for parents; paused, only while there is something to stop or erase", () => {
    const base: OwnWhatsAppView = {
      enabled: true,
      canLink: true,
      status: "none",
      method: null,
      qrSvg: null,
      pairingCode: null,
      pairingExpiresAt: null,
      linkedAt: null,
      endedAt: null,
      endReason: null,
      chats: [],
    };
    const chat = {
      id: "c",
      name: "Class 3B parents",
      size: 30,
      picked: false,
      disconnectedAt: null,
      gap: null,
      lastMessageAt: null,
    };
    expect(ownWhatsAppShown(null)).toBeNull();
    expect(ownWhatsAppShown({ ...base, canLink: false })).toBeNull();
    expect(ownWhatsAppShown(base)).toBe(base);
    const paused = { ...base, enabled: false };
    expect(ownWhatsAppShown(paused)).toBeNull();
    expect(ownWhatsAppShown({ ...paused, status: "ended" })).toBeNull();
    expect(
      ownWhatsAppShown({ ...paused, status: "ended", chats: [{ ...chat, savedMessages: 0 }] }),
    ).toBeNull();
    expect(ownWhatsAppShown({ ...paused, status: "linked" })).not.toBeNull();
    expect(
      ownWhatsAppShown({ ...paused, status: "ended", chats: [{ ...chat, savedMessages: 4 }] }),
    ).not.toBeNull();
  });

  it("accepts only the four actions, with well-formed ids", () => {
    expect(parseAction({ action: "link", method: "qr" })).toEqual({ action: "link", method: "qr" });
    expect(parseAction({ action: "link", method: "sms" })).toBeNull();
    expect(parseAction({ action: "pick", chatIds: ["not-a-uuid"] })).toBeNull();
    expect(parseAction({ action: "delete", chatId: null })).toEqual({
      action: "delete",
      chatId: null,
    });
    expect(parseAction({ action: "send", to: "anyone" })).toBeNull();
    expect(parseAction("unlink")).toBeNull();
  });
});
