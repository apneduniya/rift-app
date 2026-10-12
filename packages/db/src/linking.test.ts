import { createHash } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  deleteMyAccount,
  hitRateLimit,
  resolveAuthIdentity,
  signInIdentity,
  touchWebSession,
} from "./identity.js";
import { auditEvents, authIdentities, userEmails, users, webSessions } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"), 8);
afterAll(() => pool.end());

/** A fresh fictional address per test, so tests never share accounts. */
const address = (domain = "gmail.com") => `maya.${uuidv7().slice(-12)}@${domain}`;

const google = (subject: string, email: string, emailVerified = true, displayName = "Maya") =>
  withSystem(db, (tx) =>
    signInIdentity(tx, {
      provider: "google",
      subject,
      email,
      emailVerified,
      newUserId: uuidv7(),
      identityId: uuidv7(),
      displayName,
    }),
  );

const byEmail = (email: string, displayName = "Maya") =>
  withSystem(db, (tx) =>
    signInIdentity(tx, {
      provider: "email",
      subject: email.trim().toLowerCase(),
      email,
      emailVerified: true,
      newUserId: uuidv7(),
      identityId: uuidv7(),
      displayName,
    }),
  );

const identitiesOf = (userId: string) =>
  withUser(db, userId, (tx) =>
    tx
      .select({ provider: authIdentities.provider, email: authIdentities.email })
      .from(authIdentities)
      .where(eq(authIdentities.userId, userId)),
  );

describe("one account per person (account linking)", () => {
  it("signs a Google sign-in into the account that verified the address by email code", async () => {
    const email = address();
    const first = await byEmail(email);
    expect(first?.outcome).toBe("created");
    const second = await google(`g-${uuidv7()}`, email);
    expect(second).toEqual({ userId: first?.userId, outcome: "linked" });
    expect((await identitiesOf(first!.userId)).map((i) => i.provider).toSorted()).toEqual([
      "email",
      "google",
    ]);
  });

  it("signs an email-code sign-in into the account Google verified", async () => {
    const email = address();
    const subject = `g-${uuidv7()}`;
    const first = await google(subject, email);
    expect(first?.outcome).toBe("created");
    expect(await byEmail(email)).toEqual({ userId: first?.userId, outcome: "linked" });
    // …and both ways in keep working.
    expect(await google(subject, email)).toEqual({ userId: first?.userId, outcome: "existing" });
    expect(await byEmail(email)).toEqual({ userId: first?.userId, outcome: "existing" });
  });

  it("ignores case and surrounding spaces, and keeps Gmail dots and +tags distinct", async () => {
    const email = address();
    const first = await byEmail(email);
    const linked = await google(`g-${uuidv7()}`, `  ${email.toUpperCase()} `);
    expect(linked?.userId).toBe(first?.userId);
    const [local, domain] = email.split("@");
    const tagged = await byEmail(`${local}+rift@${domain}`);
    expect(tagged?.outcome).toBe("created");
    expect(tagged?.userId).not.toBe(first?.userId);
  });

  it("never links on an unverified Google address, and never lets it claim the address", async () => {
    const email = address("example.com");
    const owner = await byEmail(email);
    const unverified = await google(`g-${uuidv7()}`, email, false);
    expect(unverified?.outcome).toBe("created");
    expect(unverified?.userId).not.toBe(owner?.userId);

    // An unverified Google sign-in first does not take the address from its later real owner.
    const other = address("example.com");
    const squatter = await google(`g-${uuidv7()}`, other, false);
    const realOwner = await byEmail(other);
    expect(realOwner?.outcome).toBe("created");
    expect(realOwner?.userId).not.toBe(squatter?.userId);
  });

  it("keeps an identity with its user, and never moves an address another user owns", async () => {
    const subject = `g-${uuidv7()}`;
    const a = await google(subject, address());
    const taken = address();
    const b = await byEmail(taken);
    // Google now reports an address that B owns: still A (by subject), and B keeps the address.
    expect(await google(subject, taken)).toEqual({ userId: a?.userId, outcome: "existing" });
    const owners = await withUser(db, b!.userId, (tx) =>
      tx.select().from(userEmails).where(eq(userEmails.email, taken)),
    );
    expect(owners.map((o) => o.userId)).toEqual([b?.userId]);
    // An identity cannot be attached to a second user even directly in the database.
    expect(
      await pgErrorOf(
        seed(adminUrl, [
          [
            "insert into app.auth_identities (id, user_id, provider, subject, email) values ($1, $2, 'google', $3, 'x@example.com')",
            [uuidv7(), b?.userId, subject],
          ],
        ]),
      ),
    ).toMatch(/duplicate key/);
  });

  it("creates exactly one account when the same person signs in twice at once", async () => {
    const email = address();
    const subject = `g-${uuidv7()}`;
    const results = await Promise.all([
      byEmail(email),
      google(subject, email),
      byEmail(email.toUpperCase()),
      google(subject, email),
    ]);
    const ids = new Set(results.map((r) => r?.userId));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r?.outcome === "created")).toHaveLength(1);
  });

  it("records sign-in and linking in the user's audit log, without the address", async () => {
    const email = address();
    const first = await byEmail(email);
    await google(`g-${uuidv7()}`, email);
    const events = await withUser(db, first!.userId, (tx) =>
      tx.select().from(auditEvents).where(eq(auditEvents.userId, first!.userId)),
    );
    expect(events.map((e) => e.type).toSorted()).toEqual([
      "auth.identity_linked",
      "auth.sign_in",
      "auth.sign_in",
    ]);
    expect(JSON.stringify(events.map((e) => e.data))).not.toContain(email);
  });

  it("lets owners read only their own verified addresses", async () => {
    const a = await byEmail(address());
    const b = await byEmail(address());
    const seen = await withUser(db, a!.userId, (tx) => tx.select().from(userEmails));
    expect(seen.map((r) => r.userId)).toEqual([a?.userId]);
    expect(seen.map((r) => r.userId)).not.toContain(b?.userId);
    expect(
      await pgErrorOf(
        withUser(db, a!.userId, (tx) =>
          tx
            .insert(userEmails)
            .values({ email: address(), userId: a!.userId, verifiedVia: "email" }),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("refuses an email identity that is not its own verified address", async () => {
    expect(
      await pgErrorOf(
        withSystem(db, (tx) =>
          signInIdentity(tx, {
            provider: "email",
            subject: "someone-else@example.com",
            email: "maya@example.com",
            emailVerified: true,
            newUserId: uuidv7(),
            identityId: uuidv7(),
            displayName: null,
          }),
        ),
      ),
    ).toMatch(/email identity is its verified address/);
  });
});

describe("account deletion requests (ADR-0015 §8)", () => {
  it("close every way in, so the person can start afresh", async () => {
    const email = address();
    const subject = `g-${uuidv7()}`;
    const first = await google(subject, email);
    const token = createHash("sha256").update(uuidv7()).digest("hex");
    await withUser(db, first!.userId, (tx) =>
      tx.insert(webSessions).values({
        id: uuidv7(),
        userId: first!.userId,
        tokenHash: token,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    await withUser(db, first!.userId, (tx) => deleteMyAccount(tx));
    expect(await withSystem(db, (tx) => touchWebSession(tx, token, 3600))).toBeNull();
    expect(await withSystem(db, (tx) => resolveAuthIdentity(tx, "google", subject))).toBeNull();
    const again = await google(subject, email);
    expect(again?.outcome).toBe("created");
    expect(again?.userId).not.toBe(first?.userId);
    const [gone] = await withUser(db, first!.userId, (tx) =>
      tx.select().from(users).where(eq(users.id, first!.userId)),
    );
    expect(gone?.status).toBe("deleted");
  });
});

describe("portal session lifetime", () => {
  it("ends after the idle timeout even before the absolute expiry", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const token = createHash("sha256").update(uuidv7()).digest("hex");
    await withUser(db, priya, (tx) =>
      tx.insert(webSessions).values({
        id: uuidv7(),
        userId: priya,
        tokenHash: token,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      }),
    );
    expect(await withSystem(db, (tx) => touchWebSession(tx, token, 3600))).toBe(priya);
    await seed(adminUrl, [
      [
        "update app.web_sessions set last_seen_at = now() - interval '2 hours' where token_hash = $1",
        [token],
      ],
    ]);
    expect(await withSystem(db, (tx) => touchWebSession(tx, token, 3600))).toBeNull();
    expect(await withSystem(db, (tx) => touchWebSession(tx, token, 3 * 3600))).toBe(priya);
  });
});

describe("sign-in rate limits", () => {
  it("allow up to the limit per window, per bucket", async () => {
    const bucket = `test:${uuidv7()}`;
    const hit = () => withSystem(db, (tx) => hitRateLimit(tx, bucket, 3600, 3));
    expect([await hit(), await hit(), await hit(), await hit()]).toEqual([true, true, true, false]);
    expect(await withSystem(db, (tx) => hitRateLimit(tx, `${bucket}:other`, 3600, 3))).toBe(true);
  });

  it("are unreadable to the app role", async () => {
    expect(
      await pgErrorOf(withSystem(db, (tx) => tx.execute("select * from app.rate_limits"))),
    ).toMatch(/permission denied/);
  });
});
