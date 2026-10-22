import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  gwOwnWaAuthSet,
  gwOwnWaChatsSync,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaPairing,
  gwOwnWaSessions,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import {
  loadOwnWhatsApp,
  type OwnWhatsAppPhone,
  type OwnWhatsAppView,
  ownWhatsAppShown,
  pairingNumber,
  parseAction,
  phoneTitle,
  runOwnWhatsApp,
} from "./own-whatsapp";

/** The portal side of linked WhatsApp (ADR-0030): parents only, any phone, default none, no keys. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
afterEach(() => vi.unstubAllEnvs());

/** Fictional numbers in the unassigned +999 range. */
const fakeNumber = () => `+9990${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const groupJid = () => `1203630${Math.floor(Math.random() * 1e9)}@g.us`;

let maya = "";
let ravi = "";
let kid = "";
let kidMember = "";

const sessionOf = async (linkId: string) =>
  (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.linkId === linkId)?.sessionId ??
  "";

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya");
  ravi = await seedUser(adminUrl, "Ravi");
  kid = await seedUser(adminUrl, "Aarav");
  kidMember = uuidv7();
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'child')",
      [kidMember, household, kid],
    ],
    [
      "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'co_admin')",
      [household, ravi],
    ],
  ]);
});

describe("Linked WhatsApp on the portal", () => {
  it("starts with no phones; parents get the family's children; children can't link", async () => {
    expect(await loadOwnWhatsApp(db, maya)).toEqual({
      enabled: true,
      canLink: true,
      children: [{ id: kidMember, name: "Aarav" }],
      phones: [],
    });
    expect(await loadOwnWhatsApp(db, kid)).toMatchObject({ canLink: false, children: [] });
    expect(
      await runOwnWhatsApp(db, kid, {
        action: "link",
        method: "qr",
        whose: "mine",
        childId: null,
        label: null,
        number: null,
      }),
    ).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("pairs by QR, lists groups, picks, unlinks keeping messages, and deletes on request", async () => {
    const linked0 = await runOwnWhatsApp(db, maya, {
      action: "link",
      method: "qr",
      whose: "mine",
      childId: null,
      label: null,
      number: null,
    });
    expect(linked0).toMatchObject({ ok: true });
    const linkId = linked0.ok ? (linked0.linkId ?? "") : "";
    expect((await loadOwnWhatsApp(db, maya)).phones).toEqual([
      expect.objectContaining({ id: linkId, status: "pairing", title: "Your phone", mine: true }),
    ]);
    // The gateway's side, as the session manager does it.
    const session = await sessionOf(linkId);
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, session, {
        qr: "2@fictional",
        code: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    expect((await loadOwnWhatsApp(db, maya)).phones[0]?.qrSvg).toMatch(/^<svg/);

    await withSystem(db, (tx) => gwOwnWaLinked(tx, session, fakeNumber()));
    await withSystem(db, (tx) =>
      gwOwnWaAuthSet(tx, session, new Map([["creds", "SECRET-ENVELOPE"]])),
    );
    const jid = groupJid();
    await withSystem(db, (tx) =>
      gwOwnWaChatsSync(tx, session, [{ jid, name: "Class 3B parents", size: 30 }]),
    );
    const linked = (await loadOwnWhatsApp(db, maya)).phones[0];
    expect(linked).toMatchObject({ status: "linked", qrSvg: null });
    expect(linked?.chats).toEqual([
      expect.objectContaining({ name: "Class 3B parents", picked: false }),
    ]);
    expect(JSON.stringify(await loadOwnWhatsApp(db, maya))).not.toContain("SECRET-ENVELOPE");

    const chatId = linked?.chats[0]?.id ?? "";
    expect(await runOwnWhatsApp(db, maya, { action: "pick", linkId, chatIds: [chatId] })).toEqual({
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

    expect(await runOwnWhatsApp(db, maya, { action: "unlink", linkId })).toEqual({ ok: true });
    const after = (await loadOwnWhatsApp(db, maya)).phones[0];
    expect(after).toMatchObject({ status: "ended", endReason: "unlinked" });
    expect(after?.chats[0]).toMatchObject({ savedMessages: 1, picked: true });
    expect(after?.chats[0]?.disconnectedAt).not.toBeNull();

    expect(await runOwnWhatsApp(db, maya, { action: "delete", linkId, chatId: chatId })).toEqual({
      ok: true,
      deleted: 1,
    });
    // Delete everything on an ended phone: the phone leaves the list.
    expect(await runOwnWhatsApp(db, maya, { action: "delete", linkId, chatId: null })).toEqual({
      ok: true,
      deleted: 0,
    });
    expect((await loadOwnWhatsApp(db, maya)).phones).toEqual([]);
  });

  it("links a child's phone by code, shown to both parents and not to the child", async () => {
    const bad = await runOwnWhatsApp(db, maya, {
      action: "link",
      method: "code",
      whose: "child",
      childId: kidMember,
      label: null,
      number: "8123 4567",
    });
    expect(bad).toEqual({ ok: false, reason: "bad_number" });
    const r = await runOwnWhatsApp(db, maya, {
      action: "link",
      method: "code",
      whose: "child",
      childId: kidMember,
      label: null,
      number: "+999 0 123-456-78",
    });
    expect(r).toMatchObject({ ok: true });
    const linkId = r.ok ? (r.linkId ?? "") : "";
    expect(
      (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.linkId === linkId)
        ?.pairingNumber,
    ).toBe("+999012345678");
    const view = await loadOwnWhatsApp(db, maya);
    expect(JSON.stringify(view)).not.toContain("12345678");
    expect(view.phones.find((p) => p.id === linkId)).toMatchObject({
      whose: "child",
      title: "Aarav's phone",
      childName: "Aarav",
      mine: true,
    });
    expect((await loadOwnWhatsApp(db, ravi)).phones.find((p) => p.id === linkId)).toMatchObject({
      title: "Aarav's phone",
      mine: false,
      linkedBy: "Maya",
      pairingCode: null,
    });
    expect((await loadOwnWhatsApp(db, kid)).phones).toEqual([]);
    expect(ownWhatsAppShown(await loadOwnWhatsApp(db, kid))).toBeNull();
    // The other parent may unlink it; only Maya may relink it.
    expect(
      await runOwnWhatsApp(db, ravi, { action: "relink", linkId, method: "qr", number: null }),
    ).toEqual({ ok: false, reason: "unknown_link" });
    expect(await runOwnWhatsApp(db, ravi, { action: "unlink", linkId })).toEqual({ ok: true });
    expect(
      await runOwnWhatsApp(db, maya, { action: "relink", linkId, method: "qr", number: null }),
    ).toEqual({ ok: true, linkId });
  });

  it("the kill switch pauses linking, relinking and picking, never unlink or delete", async () => {
    const r = await runOwnWhatsApp(db, maya, {
      action: "link",
      method: "qr",
      whose: "other",
      childId: null,
      label: "Work phone",
      number: null,
    });
    const linkId = r.ok ? (r.linkId ?? "") : "";
    vi.stubEnv("OWN_WA_READ", "0");
    expect((await loadOwnWhatsApp(db, maya)).enabled).toBe(false);
    expect(
      await runOwnWhatsApp(db, maya, {
        action: "link",
        method: "code",
        whose: "mine",
        childId: null,
        label: null,
        number: fakeNumber(),
      }),
    ).toEqual({ ok: false, reason: "paused" });
    expect(
      await runOwnWhatsApp(db, maya, { action: "relink", linkId, method: "qr", number: null }),
    ).toEqual({ ok: false, reason: "paused" });
    expect(await runOwnWhatsApp(db, maya, { action: "pick", linkId, chatIds: [] })).toEqual({
      ok: false,
      reason: "paused",
    });
    expect((await runOwnWhatsApp(db, maya, { action: "unlink", linkId })).ok).toBe(true);
    expect((await runOwnWhatsApp(db, maya, { action: "delete", linkId, chatId: null })).ok).toBe(
      true,
    );
  });

  it("shows for parents; paused, only with something to stop or erase; delete-only for former parents", () => {
    const base: OwnWhatsAppView = { enabled: true, canLink: true, children: [], phones: [] };
    const phone: OwnWhatsAppPhone = {
      id: "p",
      whose: "mine",
      childId: null,
      childName: null,
      label: null,
      title: "Your phone",
      mine: true,
      linkedBy: "Maya",
      status: "ended",
      method: "qr",
      qrSvg: null,
      pairingCode: null,
      pairingExpiresAt: null,
      linkedAt: null,
      endedAt: null,
      endReason: "unlinked",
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
    expect(ownWhatsAppShown(base)).toBe(base);
    const paused = { ...base, enabled: false };
    expect(ownWhatsAppShown(paused)).toBeNull();
    expect(ownWhatsAppShown({ ...paused, phones: [phone] })).toBeNull();
    expect(
      ownWhatsAppShown({
        ...paused,
        phones: [{ ...phone, chats: [{ ...chat, savedMessages: 0 }] }],
      }),
    ).toBeNull();
    expect(
      ownWhatsAppShown({ ...paused, phones: [{ ...phone, status: "linked" }] }),
    ).not.toBeNull();
    expect(
      ownWhatsAppShown({
        ...paused,
        phones: [{ ...phone, chats: [{ ...chat, savedMessages: 4 }] }],
      }),
    ).not.toBeNull();
    // Not a parent: nothing unless they have phones (then delete-only), even while paused.
    const former = { ...base, canLink: false };
    expect(ownWhatsAppShown(former)).toBeNull();
    expect(ownWhatsAppShown({ ...former, phones: [phone] })).not.toBeNull();
    expect(ownWhatsAppShown({ ...former, enabled: false, phones: [phone] })).not.toBeNull();
  });

  it("names phones: the label, your phone, the child's phone, or someone else's", () => {
    const p = { label: null, childName: null, mine: true, linkedBy: "Maya" };
    expect(phoneTitle({ ...p, whose: "mine" })).toBe("Your phone");
    expect(phoneTitle({ ...p, whose: "mine", mine: false })).toBe("Maya's phone");
    expect(phoneTitle({ ...p, whose: "child", childName: "Aarav" })).toBe("Aarav's phone");
    expect(phoneTitle({ ...p, whose: "child" })).toBe("A child's phone");
    expect(phoneTitle({ ...p, whose: "other" })).toBe("Someone else's phone");
    expect(phoneTitle({ ...p, whose: "other", label: "Work phone" })).toBe("Work phone");
  });

  it("reads a typed number as E.164 with its country code, or not at all", () => {
    expect(pairingNumber("+65 8123 4567")).toBe("+6581234567");
    expect(pairingNumber("0065 (8123) 4567")).toBe("+6581234567");
    expect(pairingNumber("+91 98765-43210")).toBe("+919876543210");
    expect(pairingNumber("81234567")).toBeNull();
    expect(pairingNumber("+0 123 4567")).toBeNull();
    expect(pairingNumber("+65 8123 4567 ext 2")).toBeNull();
    expect(pairingNumber(null)).toBeNull();
  });

  it("accepts only the actions, with well-formed ids", () => {
    const id = uuidv7();
    expect(
      parseAction({ action: "link", method: "qr", whose: "mine", childId: null, label: "Mine" }),
    ).toEqual({
      action: "link",
      method: "qr",
      whose: "mine",
      childId: null,
      label: "Mine",
      number: null,
    });
    expect(parseAction({ action: "link", method: "sms", whose: "mine" })).toBeNull();
    expect(parseAction({ action: "link", method: "qr", whose: "neighbour" })).toBeNull();
    expect(parseAction({ action: "link", method: "qr", whose: "child", childId: "x" })).toBeNull();
    expect(parseAction({ action: "link", method: "qr", whose: "other", label: 7 })).toBeNull();
    expect(
      parseAction({ action: "relink", linkId: id, method: "code", number: "+6581234567" }),
    ).toEqual({ action: "relink", linkId: id, method: "code", number: "+6581234567" });
    expect(parseAction({ action: "pick", linkId: id, chatIds: ["not-a-uuid"] })).toBeNull();
    expect(parseAction({ action: "pick", chatIds: [] })).toBeNull();
    expect(parseAction({ action: "delete", linkId: id, chatId: null })).toEqual({
      action: "delete",
      linkId: id,
      chatId: null,
    });
    expect(parseAction({ action: "unlink" })).toBeNull();
    expect(parseAction({ action: "send", to: "anyone" })).toBeNull();
    expect(parseAction("unlink")).toBeNull();
  });
});
