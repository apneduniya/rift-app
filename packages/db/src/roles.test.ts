import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@rift/core";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  answerInviteRenewal,
  askInviteRenewal,
  createHouseholdInvite,
  FAMILY_MAX_ACCOUNTS,
  FamilyError,
  type InviteRole,
  redeemHouseholdInvite,
  removeHouseholdMember,
  resendHouseholdInvite,
  saveChildProfile,
} from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { setFamilyDuty } from "./mail-alerts.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

/**
 * Owner, many co-admins, adults (ADR-0035): who may invite and remove, the family cap, and that
 * an adult gets no parent powers. Fictional people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

async function q<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

/** Someone with a private WhatsApp chat, so Otie can tell them things. */
async function person(name: string): Promise<string> {
  const id = await seedUser(adminUrl, name);
  await seed(adminUrl, [
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
      [uuidv7(), `+9997${Math.floor(Math.random() * 1e8)}`, id],
    ],
  ]);
  return id;
}

async function join(household: string, userId: string, role: string) {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, $4)",
      [id, household, userId, role],
    ],
  ]);
  return id;
}

/** Maya (owner) with Ravi (co-admin), Kabir (adult) and Aarav (child). */
async function family() {
  const maya = await person("Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const [ravi, kabir, aarav] = [await person("Ravi"), await person("Kabir"), await person("Aarav")];
  return {
    maya,
    ravi,
    kabir,
    aarav,
    household,
    mayaMember: (
      await q<{ id: string }>("select id from app.household_members where user_id = $1", [maya])
    )[0]!.id,
    raviMember: await join(household, ravi, "co_admin"),
    kabirMember: await join(household, kabir, "adult"),
    aaravMember: await join(household, aarav, "child"),
  };
}

async function invite(by: string, role: InviteRole, name: string) {
  const hash = createHash("sha256").update(randomBytes(32)).digest("hex");
  await withUser(db, by, (tx) =>
    createHouseholdInvite(tx, {
      id: uuidv7(),
      tokenHash: hash,
      role,
      inviteeName: name,
      memberId: null,
      ttlSeconds: 3600,
    }),
  );
  return hash;
}

async function familyError(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    if (e instanceof FamilyError) return e.reason;
    throw e;
  }
  throw new Error("expected a FamilyError");
}

describe("owner, co-admins and adults (ADR-0035)", () => {
  it("caps a family at 12 people with an account, counting open invites", async () => {
    const f = await family();
    // 4 members; invites up to the cap, then `family_full`.
    for (let i = 4; i < FAMILY_MAX_ACCOUNTS; i++) await invite(f.ravi, "adult", `Adult ${i}`);
    expect(await familyError(invite(f.maya, "child", "One more"))).toBe("family_full");
    // A child profile has no account and doesn't count.
    await withUser(db, f.maya, (tx) =>
      saveChildProfile(tx, { id: uuidv7(), name: "Mira", age: 4, schoolLevel: null, colour: null }),
    );
  });

  it("an adult gets no parent powers", async () => {
    const f = await family();
    expect(await familyError(invite(f.kabir, "child", "Ethan"))).toBe("not_allowed");
    expect(
      await familyError(
        withUser(db, f.kabir, (tx) =>
          saveChildProfile(tx, {
            id: uuidv7(),
            name: "Mira",
            age: 4,
            schoolLevel: null,
            colour: null,
          }),
        ),
      ),
    ).toBe("not_allowed");
    expect(
      await pgErrorOf(
        seed(adminUrl, [
          [
            "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household) values ($1, $2, $3, 'claude', 'connected', true)",
            [uuidv7(), f.kabir, f.household],
          ],
        ]),
      ),
    ).toMatch(/only a parent/);
    expect(await withUser(db, f.kabir, (tx) => setFamilyDuty(tx, "home", f.kabir))).toBe(
      "not_allowed",
    );
  });

  it("any parent removes a co-admin, never the owner", async () => {
    const f = await family();
    const dev = await person("Dev");
    const devMember = await join(f.household, dev, "co_admin");
    expect(await withUser(db, f.ravi, (tx) => removeHouseholdMember(tx, devMember))).toMatchObject({
      ok: true,
    });
    expect(
      await withUser(db, f.ravi, (tx) => removeHouseholdMember(tx, f.mayaMember)),
    ).toMatchObject({ ok: false });
  });

  it("an adult invite joins as an adult", async () => {
    const f = await family();
    const hash = await invite(f.ravi, "adult", "Zara");
    const zara = await person("Zara");
    expect(await withUser(db, zara, (tx) => redeemHouseholdInvite(tx, hash))).toEqual({
      outcome: "joined",
      householdId: f.household,
    });
    expect(await q("select role from app.household_members where user_id = $1", [zara])).toEqual([
      { role: "adult" },
    ]);
  });

  it("brings an expired invite back only while the family has room (resend and Flow E6)", async () => {
    const f = await family();
    const old = await invite(f.maya, "adult", "Zara");
    const [inv] = await q<{ id: string }>(
      "select id from app.household_invites where token_hash = $1",
      [old],
    );
    await q(
      "update app.household_invites set expires_at = now() - interval '1 minute', created_at = now() - interval '2 days' where id = $1",
      [inv!.id],
    );
    // 4 members; fill the other 8 places with open invites.
    for (let i = 4; i < FAMILY_MAX_ACCOUNTS; i++) await invite(f.ravi, "adult", `Adult ${i}`);
    const resend = () =>
      withUser(db, f.maya, (tx) =>
        resendHouseholdInvite(tx, {
          id: inv!.id,
          newId: uuidv7(),
          newTokenHash: `${uuidv7()}${uuidv7()}`,
          ttlSeconds: 3600,
        }),
      );
    expect(await familyError(resend())).toBe("family_full");
    // Asked from the expired page, answered "Send new link" in chat: told the family is full.
    expect(
      await withSystem(db, (tx) =>
        askInviteRenewal(tx, { tokenHash: old, outboxId: uuidv7(), payload: { text: "x" } }),
      ),
    ).toBe(true);
    const answer = () =>
      withSystem(db, (tx) =>
        answerInviteRenewal(tx, {
          userId: f.maya,
          yes: true,
          newId: uuidv7(),
          newTokenHash: `${uuidv7()}${uuidv7()}`,
          ttlSeconds: 3600,
        }),
      );
    expect(await answer()).toEqual({ inviteeName: "Zara", renewed: false, full: true });
    // Room again (an invite revoked): the same request still works.
    await q(
      "update app.household_invites set revoked_at = now() where household_id = $1 and invitee_name = 'Adult 4'",
      [f.household],
    );
    expect(await answer()).toEqual({ inviteeName: "Zara", renewed: true, full: false });
  });
});
