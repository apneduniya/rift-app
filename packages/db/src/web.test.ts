import { createHash } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { hashCode } from "./hash.js";
import {
  checkInvite,
  claimInvite,
  ensureMyHousehold,
  holdInvite,
  issueEmailCode,
  issueLinkCode,
  redeemEmailCode,
  redeemLinkCode,
  resolveAuthIdentity,
  resolveWebSession,
  signInIdentity,
} from "./identity.js";
import { aiPlans, authIdentities, users, webSessions } from "./schema/index.js";
import { HASH_KEY, pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const tokenHash = () => createHash("sha256").update(uuidv7()).digest("hex");
const code = () => hashCode(uuidv7().slice(-8).toUpperCase(), HASH_KEY);

async function adminRow<T>(text: string, values: unknown[]): Promise<T | undefined> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query(text, values)).rows[0] as T | undefined;
  } finally {
    await c.end();
  }
}

describe("Google sign-in identities (ADR-0011)", () => {
  it("resolve a subject to its user before any session exists, and nothing else", async () => {
    const subject = `google-${uuidv7()}`;
    const signedIn = await withSystem(db, (tx) =>
      signInIdentity(tx, {
        provider: "google",
        subject,
        email: `priya.${uuidv7()}@gmail.com`,
        emailVerified: true,
        newUserId: uuidv7(),
        identityId: uuidv7(),
        displayName: "Priya",
      }),
    );
    expect(await withSystem(db, (tx) => resolveAuthIdentity(tx, "google", subject))).toBe(
      signedIn?.userId,
    );
    expect(await withSystem(db, (tx) => resolveAuthIdentity(tx, "google", "nobody"))).toBeNull();
    expect(await withSystem(db, (tx) => tx.select().from(authIdentities))).toEqual([]);
  });

  it("cannot be created directly by the app role, for anyone", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(authIdentities).values({
            id: uuidv7(),
            userId: priya,
            provider: "google",
            subject: `google-${uuidv7()}`,
            email: "priya@example.com",
          }),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});

describe("portal sessions (ADR-0011)", () => {
  it("resolve while live and stop after server-side revocation", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const hash = tokenHash();
    const id = uuidv7();
    await withUser(db, priya, (tx) =>
      tx.insert(webSessions).values({
        id,
        userId: priya,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    expect(await withSystem(db, (tx) => resolveWebSession(tx, hash))).toBe(priya);
    await withUser(db, priya, (tx) =>
      tx.update(webSessions).set({ revokedAt: new Date() }).where(eq(webSessions.id, id)),
    );
    expect(await withSystem(db, (tx) => resolveWebSession(tx, hash))).toBeNull();
  });

  it("do not resolve once expired, or for a deleted user", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const expired = tokenHash();
    const live = tokenHash();
    await withUser(db, priya, (tx) =>
      tx.insert(webSessions).values([
        {
          id: uuidv7(),
          userId: priya,
          tokenHash: expired,
          expiresAt: new Date(Date.now() + 60_000),
        },
        { id: uuidv7(), userId: priya, tokenHash: live, expiresAt: new Date(Date.now() + 60_000) },
      ]),
    );
    await seed(adminUrl, [
      [
        "update app.web_sessions set created_at = now() - interval '2 days', expires_at = now() - interval '1 day' where token_hash = $1",
        [expired],
      ],
    ]);
    expect(await withSystem(db, (tx) => resolveWebSession(tx, expired))).toBeNull();
    expect(await withSystem(db, (tx) => resolveWebSession(tx, live))).toBe(priya);
    await seed(adminUrl, [["update app.users set status = 'deleted' where id = $1", [priya]]]);
    expect(await withSystem(db, (tx) => resolveWebSession(tx, live))).toBeNull();
  });

  it("are invisible to other users", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    await withUser(db, priya, (tx) =>
      tx.insert(webSessions).values({
        id: uuidv7(),
        userId: priya,
        tokenHash: tokenHash(),
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    expect(
      await withUser(db, arjun, (tx) =>
        tx.select().from(webSessions).where(eq(webSessions.userId, priya)),
      ),
    ).toEqual([]);
  });
});

describe("invite holds (S1b)", () => {
  it("extend a valid invite to 14 days and forget the email when claimed", async () => {
    const h = code();
    await seed(adminUrl, [
      [
        "insert into app.invites (id, code_hash, expires_at) values ($1, $2, now() + interval '1 hour')",
        [uuidv7(), h],
      ],
    ]);
    expect(await withSystem(db, (tx) => holdInvite(tx, h, "maya@example.com"))).toBe(true);
    const held = await adminRow<{ days: number; hold_email: string }>(
      "select extract(day from expires_at - now())::int as days, hold_email from app.invites where code_hash = $1",
      [h],
    );
    expect(held).toEqual({ days: 13, hold_email: "maya@example.com" });
    expect(await withSystem(db, (tx) => checkInvite(tx, h))).toBe(true);

    const maya = await seedUser(adminUrl, "Maya");
    expect(await withUser(db, maya, (tx) => claimInvite(tx, h))).toBe(true);
    const claimed = await adminRow<{ hold_email: string | null }>(
      "select hold_email from app.invites where code_hash = $1",
      [h],
    );
    expect(claimed?.hold_email).toBeNull();
  });

  it("refuse unknown, used or expired invites", async () => {
    expect(await withSystem(db, (tx) => holdInvite(tx, code(), null))).toBe(false);
    const expired = code();
    await seed(adminUrl, [
      [
        "insert into app.invites (id, code_hash, expires_at) values ($1, $2, now() - interval '1 hour')",
        [uuidv7(), expired],
      ],
    ]);
    expect(await withSystem(db, (tx) => holdInvite(tx, expired, null))).toBe(false);
  });
});

describe("household for sharing a plan (ADR-0005)", () => {
  it("is created once, and lets the owner share their plan", async () => {
    const maya = await seedUser(adminUrl, "Maya");
    const first = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const second = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    expect(second).toBe(first);
    const plan = uuidv7();
    await withUser(db, maya, (tx) =>
      tx.insert(aiPlans).values({
        id: plan,
        ownerUserId: maya,
        provider: "claude",
        householdId: first,
        sharedWithHousehold: true,
        status: "connected",
      }),
    );
    const [row] = await withUser(db, maya, (tx) =>
      tx.select().from(aiPlans).where(eq(aiPlans.id, plan)),
    );
    expect(row?.sharedWithHousehold).toBe(true);
  });

  it("needs a signed-in user", async () => {
    expect(await pgErrorOf(withSystem(db, (tx) => ensureMyHousehold(tx)))).toMatch(
      /no current user/,
    );
  });
});

describe("finishing web sign-up on WhatsApp (ADR-0015 §2a)", () => {
  it("activates an account waiting at the WhatsApp step when its code arrives", async () => {
    const maya = await seedUser(adminUrl, "Maya");
    await withUser(db, maya, (tx) =>
      tx.update(users).set({ onboardingStep: "whatsapp" }).where(eq(users.id, maya)),
    );
    const h = code();
    await withUser(db, maya, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: h, ttlSeconds: 900 }),
    );
    await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: h,
        channel: "whatsapp",
        externalId: `+9998${Math.floor(Math.random() * 1e7)}`,
        identityId: uuidv7(),
      }),
    );
    const [u] = await withUser(db, maya, (tx) => tx.select().from(users).where(eq(users.id, maya)));
    expect(u?.status).toBe("active");
    expect(u?.onboardingStep).toBeNull();
  });

  it("leaves an account that hasn't reached that step as it is", async () => {
    const ravi = await seedUser(adminUrl, "Ravi");
    const h = code();
    await withUser(db, ravi, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: h, ttlSeconds: 900 }),
    );
    await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: h,
        channel: "whatsapp",
        externalId: `+9998${Math.floor(Math.random() * 1e7)}`,
        identityId: uuidv7(),
      }),
    );
    const [u] = await withUser(db, ravi, (tx) => tx.select().from(users).where(eq(users.id, ravi)));
    expect(u?.status).toBe("onboarding");
    expect(u?.onboardingStep).toBe("plan");
  });
});

const issue = (emailHash: string, codeHash: string) =>
  withSystem(db, (tx) =>
    issueEmailCode(tx, { id: uuidv7(), emailHash, codeHash, ttlSeconds: 600 }),
  );

describe("email sign-in codes", () => {
  it("work once, and only for their email", async () => {
    const email = tokenHash();
    const good = code();
    expect(await issue(email, good)).toBe(true);
    expect(await withSystem(db, (tx) => redeemEmailCode(tx, tokenHash(), good))).toBe(false);
    expect(await withSystem(db, (tx) => redeemEmailCode(tx, email, good))).toBe(true);
    expect(await withSystem(db, (tx) => redeemEmailCode(tx, email, good))).toBe(false);
  });

  it("die after five wrong tries", async () => {
    const email = tokenHash();
    const good = code();
    await issue(email, good);
    for (let i = 0; i < 5; i++)
      expect(await withSystem(db, (tx) => redeemEmailCode(tx, email, code()))).toBe(false);
    expect(await withSystem(db, (tx) => redeemEmailCode(tx, email, good))).toBe(false);
  });

  it("retire the previous code and limit how often one address asks", async () => {
    const email = tokenHash();
    const first = code();
    await issue(email, first);
    await issue(email, code());
    expect(await withSystem(db, (tx) => redeemEmailCode(tx, email, first))).toBe(false);
    for (let i = 0; i < 3; i++) expect(await issue(email, code())).toBe(true);
    expect(await issue(email, code())).toBe(false);
  });

  it("are unreadable to the app role", async () => {
    expect(
      await pgErrorOf(withSystem(db, (tx) => tx.execute("select * from app.email_codes"))),
    ).toMatch(/permission denied/);
  });
});
