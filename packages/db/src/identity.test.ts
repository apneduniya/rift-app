import { uuidv7 } from "@rift/core";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { hashCode } from "./hash.js";
import {
  checkInvite,
  claimInvite,
  issueLinkCode,
  myWhatsAppLink,
  redeemLinkCode,
  resolveIdentity,
} from "./identity.js";
import { HASH_KEY, pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

let n = 0;
// +999 is an unassigned country code: never a real person (AGENTS.md).
const fakeNumber = () =>
  `+999${String(++n).padStart(4, "0")}${Math.floor(Math.random() * 100_000)}`;
const code = () => hashCode(uuidv7().slice(-8).toUpperCase(), HASH_KEY);

async function seedInvite(codeHash: string, expiresIn = "1 day"): Promise<void> {
  await seed(adminUrl, [
    [
      `insert into app.invites (id, code_hash, expires_at) values ($1, $2, now() + $3::interval)`,
      [uuidv7(), codeHash, expiresIn],
    ],
  ]);
}

describe("invite gate (DEC-1)", () => {
  it("keeps the invites table unreadable to the app role", async () => {
    expect(
      await pgErrorOf(withSystem(db, (tx) => tx.execute("select * from app.invites"))),
    ).toMatch(/permission denied/);
  });

  it("accepts a valid code once", async () => {
    const h = code();
    await seedInvite(h);
    expect(await withSystem(db, (tx) => checkInvite(tx, h))).toBe(true);
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    expect(await withUser(db, priya, (tx) => claimInvite(tx, h))).toBe(true);
    expect(await withUser(db, arjun, (tx) => claimInvite(tx, h))).toBe(false);
    expect(await withSystem(db, (tx) => checkInvite(tx, h))).toBe(false);
  });

  it("rejects unknown and expired codes", async () => {
    const expired = code();
    await seedInvite(expired, "-1 hour");
    expect(await withSystem(db, (tx) => checkInvite(tx, expired))).toBe(false);
    expect(await withSystem(db, (tx) => checkInvite(tx, code()))).toBe(false);
  });

  it("cannot be claimed without a signed-in user", async () => {
    const h = code();
    await seedInvite(h);
    expect(await withSystem(db, (tx) => claimInvite(tx, h))).toBe(false);
  });
});

describe("WhatsApp linking by reverse OTP (ADR-0015)", () => {
  it("binds the sender to the user who issued the code, once", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const h = code();
    const phone = fakeNumber();
    await withUser(db, priya, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: h, ttlSeconds: 900 }),
    );

    expect(await withSystem(db, (tx) => resolveIdentity(tx, "whatsapp", phone))).toBeNull();
    const bound = await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: h,
        channel: "whatsapp",
        externalId: phone,
        identityId: uuidv7(),
      }),
    );
    expect(bound).toBe(priya);
    expect(await withSystem(db, (tx) => resolveIdentity(tx, "whatsapp", phone))).toBe(priya);

    const again = await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: h,
        channel: "whatsapp",
        externalId: fakeNumber(),
        identityId: uuidv7(),
      }),
    );
    expect(again).toBeNull();
  });

  it("never moves a number that already belongs to someone else", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const phone = fakeNumber();
    const first = code();
    const second = code();
    await withUser(db, priya, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: first, ttlSeconds: 900 }),
    );
    await withUser(db, arjun, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: second, ttlSeconds: 900 }),
    );
    await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: first,
        channel: "whatsapp",
        externalId: phone,
        identityId: uuidv7(),
      }),
    );
    const stolen = await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: second,
        channel: "whatsapp",
        externalId: phone,
        identityId: uuidv7(),
      }),
    );
    expect(stolen).toBeNull();
    expect(await withSystem(db, (tx) => resolveIdentity(tx, "whatsapp", phone))).toBe(priya);
  });

  it("retires the previous code when a new one is issued", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const old = code();
    await withUser(db, priya, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: old, ttlSeconds: 900 }),
    );
    await withUser(db, priya, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: code(), ttlSeconds: 900 }),
    );
    const r = await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: old,
        channel: "whatsapp",
        externalId: fakeNumber(),
        identityId: uuidv7(),
      }),
    );
    expect(r).toBeNull();
  });

  it("rejects expired codes", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const h = code();
    await withUser(db, priya, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: h, ttlSeconds: 900 }),
    );
    await seed(adminUrl, [
      [
        "update app.link_codes set created_at = now() - interval '1 hour', expires_at = now() - interval '59 minutes' where code_hash = $1",
        [h],
      ],
    ]);
    const r = await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: h,
        channel: "whatsapp",
        externalId: fakeNumber(),
        identityId: uuidv7(),
      }),
    );
    expect(r).toBeNull();
  });

  it("refuses codes that live longer than 15 minutes or have no user", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          issueLinkCode(tx, { id: uuidv7(), codeHash: code(), ttlSeconds: 3600 }),
        ),
      ),
    ).toMatch(/15 minutes/);
    expect(
      await pgErrorOf(
        withSystem(db, (tx) =>
          issueLinkCode(tx, { id: uuidv7(), codeHash: code(), ttlSeconds: 600 }),
        ),
      ),
    ).toMatch(/no current user/);
  });

  it("keeps link codes unreadable to the app role", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(
      await pgErrorOf(withUser(db, priya, (tx) => tx.execute("select * from app.link_codes"))),
    ).toMatch(/permission denied/);
  });
});

describe("myWhatsAppLink (Connections)", () => {
  it("shows a person only the last 4 digits of their own verified number", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const number = fakeNumber();
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), priya, number],
      ],
    ]);
    const mine = await withUser(db, priya, (tx) => myWhatsAppLink(tx, priya));
    expect(mine?.last4).toBe(number.slice(-4));
    expect(mine?.since).toBeInstanceOf(Date);
    expect(JSON.stringify(mine)).not.toContain(number);
    // RLS: asking for someone else's gives nothing.
    expect(await withUser(db, arjun, (tx) => myWhatsAppLink(tx, priya))).toBeNull();
    expect(await withUser(db, arjun, (tx) => myWhatsAppLink(tx, arjun))).toBeNull();
  });
});
