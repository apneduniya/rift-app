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
  handOverFamily,
  type InviteRole,
  leaveFamilyPreview,
  leaveMyFamily,
  redeemHouseholdInvite,
  removeHouseholdMember,
  resendHouseholdInvite,
  revokeHouseholdInvite,
  saveChildProfile,
  setMemberRole,
  type SettableRole,
} from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { setFamilyDuty } from "./mail-alerts.js";
import { OwnWaError, ownWaRelink, ownWaRequestLink } from "./own-whatsapp.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

/**
 * Owner, many co-admins, adults (ADR-0035): who may invite and remove, the family cap, that an
 * adult gets no parent powers, handing the family over, and changing roles. Fictional people only.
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

const setRole = (by: string, member: string, role: SettableRole) =>
  withUser(db, by, (tx) => setMemberRole(tx, member, role));
const roleOf = async (member: string) =>
  (await q<{ role: string }>("select role from app.household_members where id = $1", [member]))[0]
    ?.role;
const told = (userId: string) =>
  q<{ text: string }>(
    "select payload->>'text' as text from app.outbox_messages where user_id = $1 order by created_at",
    [userId],
  );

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

  it("an adult gets no parent powers, but can handle an area", async () => {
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
    // Adults may handle an area (Shaurya, 2026-11-04); children may not.
    expect(await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "home", f.kabir))).toBe("ok");
    expect(await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "bills", f.aarav))).toBe(
      "not_adult",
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

  it("any parent manages any invite, a co-admin's included", async () => {
    const f = await family();
    const hash = await invite(f.maya, "co_admin", "Dev");
    const [inv] = await q<{ id: string }>(
      "select id from app.household_invites where token_hash = $1",
      [hash],
    );
    expect(await withUser(db, f.ravi, (tx) => revokeHouseholdInvite(tx, inv!.id))).toBe(true);
    // …and resends one (review bot on #36): a co-admin's invite isn't the owner's alone any more.
    const again = await invite(f.maya, "co_admin", "Dev");
    const [next] = await q<{ id: string }>(
      "select id from app.household_invites where token_hash = $1",
      [again],
    );
    expect(
      await withUser(db, f.ravi, (tx) =>
        resendHouseholdInvite(tx, {
          id: next!.id,
          newId: uuidv7(),
          newTokenHash: `${uuidv7()}${uuidv7()}`,
          ttlSeconds: 3600,
        }),
      ),
    ).toBe(true);
  });

  it("the owner hands the family to a co-admin, or names one when leaving", async () => {
    const f = await family();
    const dev = await person("Dev");
    const devMember = await join(f.household, dev, "co_admin");
    expect(await familyError(withUser(db, f.ravi, (tx) => handOverFamily(tx, devMember)))).toBe(
      "not_allowed",
    );
    expect(await familyError(withUser(db, f.maya, (tx) => handOverFamily(tx, f.kabirMember)))).toBe(
      "bad_member",
    );

    const preview = await withUser(db, f.maya, (tx) => leaveFamilyPreview(tx));
    expect(preview).toMatchObject({ canLeave: "hand_over", coAdminMemberId: f.raviMember });
    expect(preview?.coAdmins.map((c) => c.id)).toEqual([f.raviMember, devMember]);
    expect(await withUser(db, f.maya, (tx) => leaveMyFamily(tx, f.kabirMember))).toMatchObject({
      outcome: "needs_new_admin",
    });

    await withUser(db, f.maya, (tx) => handOverFamily(tx, devMember));
    expect([await roleOf(f.mayaMember), await roleOf(devMember)]).toEqual(["co_admin", "admin"]);
    expect((await told(dev)).at(-1)?.text).toBe(
      "Maya made you the owner of your family on Otie. They stay on as a co-admin.",
    );
    expect(await withUser(db, dev, (tx) => leaveMyFamily(tx, f.raviMember))).toMatchObject({
      outcome: "left",
    });
    expect(await roleOf(f.raviMember)).toBe("admin");
    expect((await told(f.ravi)).at(-1)?.text).toBe(
      "Dev left your family on Otie and made you its owner.",
    );
  });

  it("any parent promotes and demotes, co-admins included; nobody touches the owner", async () => {
    const f = await family();
    await setRole(f.ravi, f.kabirMember, "co_admin");
    expect(await roleOf(f.kabirMember)).toBe("co_admin");
    expect((await told(f.kabir)).at(-1)?.text).toBe(
      "Ravi made you a co-admin in your family on Otie. You can now invite people and run the family's pages.",
    );
    // Shaurya, 2026-11-04: a co-admin may demote another co-admin.
    await setRole(f.kabir, f.raviMember, "adult");
    expect(await roleOf(f.raviMember)).toBe("adult");
    // Ravi is an adult now: he can't change anyone.
    expect(await familyError(setRole(f.ravi, f.kabirMember, "adult"))).toBe("not_allowed");
    expect(await familyError(setRole(f.kabir, f.mayaMember, "adult"))).toBe("not_allowed");
    // Any role to any other in one step: a child straight to co-admin (0118), and back down.
    await setRole(f.maya, f.aaravMember, "co_admin");
    expect(await roleOf(f.aaravMember)).toBe("co_admin");
    await setRole(f.maya, f.aaravMember, "adult");
    expect(await roleOf(f.aaravMember)).toBe("adult");
    // Co-admins remove co-admins too, never the owner.
    await setRole(f.maya, f.raviMember, "co_admin");
    expect(
      await withUser(db, f.kabir, (tx) => removeHouseholdMember(tx, f.raviMember)),
    ).toMatchObject({ ok: true });
    expect(
      await withUser(db, f.kabir, (tx) => removeHouseholdMember(tx, f.mayaMember)),
    ).toMatchObject({ ok: false });
  });

  it("stepping down from parent ends plan sharing and linked WhatsApp; growing up ends a child's phone link", async () => {
    const f = await family();
    const [own, childPhone] = [uuidv7(), uuidv7()];
    await seed(adminUrl, [
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household, signed_in_at) values ($1, $2, $3, 'claude', 'connected', true, now())",
        [uuidv7(), f.ravi, f.household],
      ],
      [
        "insert into app.own_wa_links (user_id, session_id, status, method, household_id) values ($1, $2, 'linked', 'qr', $3)",
        [f.ravi, own, f.household],
      ],
      [
        "insert into app.own_wa_links (user_id, session_id, status, method, whose, child_member_id, household_id) values ($1, $2, 'linked', 'qr', 'child', $3, $4)",
        [f.maya, childPhone, f.aaravMember, f.household],
      ],
      ["update app.household_members set style = 'study_buddy' where id = $1", [f.aaravMember]],
    ]);
    await setRole(f.maya, f.raviMember, "adult");
    expect(
      await q("select shared_with_household from app.ai_plans where owner_user_id = $1", [f.ravi]),
    ).toEqual([{ shared_with_household: false }]);
    // Everyone who had no plan of their own relied on Ravi's and is told.
    expect((await told(f.kabir)).map((m) => m.text)).toContainEqual(
      expect.stringMatching(/^Ravi isn't a parent in your family any more/),
    );
    expect(await told(f.ravi)).toContainEqual({
      text: "Maya made you an adult in your family on Otie. Your own chat and accounts stay yours; the parents' pages don't.",
    });
    await setRole(f.maya, f.aaravMember, "adult");
    expect(
      await q(
        "select session_id, status, end_reason from app.own_wa_links where session_id = any($1) order by session_id",
        [[own, childPhone].toSorted()],
      ),
    ).toEqual(
      [own, childPhone]
        .toSorted()
        .map((s) => ({ session_id: s, status: "ended", end_reason: "role_changed" })),
    );
    expect(
      await q("select style from app.household_members where id = $1", [f.aaravMember]),
    ).toEqual([{ style: null }]);
    // Back to a child: no duty in "who handles what".
    await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "home", f.kabir));
    await setRole(f.maya, f.kabirMember, "child");
    expect(await q("select 1 from app.family_duties where user_id = $1", [f.kabir])).toEqual([]);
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

  it("stepping down ends the school-portal reads they started; a grown-up child's phone can't be relinked", async () => {
    const f = await family();
    const [item, task, check, childPhone] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const [mayaTask, mayaCheck, onlyRavi] = [uuidv7(), uuidv7(), uuidv7()];
    const linkId = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.vault_items (id, household_id, member_id, platform, origin, label, added_by) values ($1, $2, $3, 'other', 'https://portal.example.com', 'Aarav portal', $4)",
        [item, f.household, f.aaravMember, f.ravi],
      ],
      [
        "insert into app.browser_tasks (id, household_id, item_id, requested_by, state) values ($1, $2, $3, $4, 'waiting_check')",
        [task, f.household, item, f.ravi],
      ],
      [
        "insert into app.vault_checks (id, task_id, item_id, user_id, kind, expires_at) values ($1, $2, $3, $4, 'code', now() + interval '10 minutes')",
        [check, task, item, f.ravi],
      ],
      // A login of Ravi's for Aarav's other portal, "only me".
      [
        "insert into app.vault_items (id, household_id, member_id, platform, origin, label, added_by, use_by) values ($1, $2, $3, 'other', 'https://sports.example.com', 'Aarav sports', $4, 'me')",
        [onlyRavi, f.household, f.aaravMember, f.ravi],
      ],
      // Maya's read of the login Ravi saved waits on his check.
      [
        "insert into app.browser_tasks (id, household_id, item_id, requested_by, state) values ($1, $2, $3, $4, 'waiting_check')",
        [mayaTask, f.household, item, f.maya],
      ],
      [
        "insert into app.vault_checks (id, task_id, item_id, user_id, kind, expires_at) values ($1, $2, $3, $4, 'code', now() + interval '10 minutes')",
        [mayaCheck, mayaTask, item, f.ravi],
      ],
      [
        "insert into app.own_wa_links (id, user_id, session_id, status, method, whose, child_member_id, household_id) values ($1, $2, $3, 'linked', 'qr', 'child', $4, $5)",
        [linkId, f.maya, childPhone, f.aaravMember, f.household],
      ],
    ]);
    await setRole(f.maya, f.raviMember, "adult");
    expect(await q("select state, result from app.browser_tasks where id = $1", [task])).toEqual([
      { state: "failed", result: "role_changed" },
    ]);
    expect(await q("select state from app.vault_checks where id = $1", [check])).toEqual([
      { state: "expired" },
    ]);
    // His "only me" login goes (nobody could use, remove or replace it); the shared one stays.
    expect(
      (
        await q<{ id: string }>("select id from app.vault_items where id = any($1)", [
          [item, onlyRavi],
        ])
      ).map((r) => r.id),
    ).toEqual([item]);
    // Maya's read fails too, so she can start a new one now, not after the runner times out.
    expect(
      await q("select state, result from app.browser_tasks where id = $1", [mayaTask]),
    ).toEqual([{ state: "failed", result: "role_changed" }]);
    // Aarav grows up: his phone's link ends, and it can't be linked again for the parents.
    await setRole(f.maya, f.aaravMember, "adult");
    let reason = "";
    try {
      await withUser(db, f.maya, (tx) => ownWaRelink(tx, linkId, "qr"));
    } catch (e) {
      reason = e instanceof OwnWaError ? e.reason : String(e);
    }
    expect(reason).toBe("unknown_child");
  });

  it("links WhatsApp under the family lock, so a demotion can't be overtaken", async () => {
    const f = await family();
    // Ravi starts a link while Maya demotes him: the demotion waits for the link, then ends it.
    const c = new pg.Client({ connectionString: inject("appUrl") });
    await c.connect();
    try {
      await c.query("begin");
      await c.query(
        "select set_config('app.user_id', $1, true), set_config('app.scope', 'private', true)",
        [f.ravi],
      );
      const [{ l }] = (
        await c.query<{ l: string }>(
          "select app_private.own_wa_request_link('qr', 'mine', null, null, null) as l",
        )
      ).rows as [{ l: string }];
      const demote = setRole(f.maya, f.raviMember, "adult");
      await new Promise((r) => setTimeout(r, 300));
      await c.query("commit");
      await demote;
      expect(await q("select status, end_reason from app.own_wa_links where id = $1", [l])).toEqual(
        [{ status: "ended", end_reason: "role_changed" }],
      );
    } finally {
      await c.end();
    }
    // As an adult he can't start another.
    let reason = "";
    try {
      await withUser(db, f.ravi, (tx) => ownWaRequestLink(tx, { method: "qr", whose: "mine" }));
    } catch (e) {
      reason = e instanceof OwnWaError ? e.reason : String(e);
    }
    expect(reason).toBe("not_allowed");
  });

  it("sharing a plan while a role change holds the family fails fast instead of racing it", async () => {
    const f = await family();
    const plan = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household) values ($1, $2, $3, 'claude', 'connected', false)",
        [plan, f.ravi, f.household],
      ],
    ]);
    const holder = new pg.Client({ connectionString: adminUrl });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query(
        "select pg_advisory_xact_lock(hashtextextended('rift.family:' || $1, 0))",
        [f.household],
      );
      expect(
        await pgErrorOf(
          seed(adminUrl, [
            ["update app.ai_plans set shared_with_household = true where id = $1", [plan]],
          ]),
        ),
      ).toMatch(/family: busy/);
      await holder.query("rollback");
    } finally {
      await holder.end();
    }
    // Free again: the share goes through.
    await seed(adminUrl, [
      ["update app.ai_plans set shared_with_household = true where id = $1", [plan]],
    ]);
    // A plan that stays shared still saves a sign-out or a usage limit while the family is busy:
    // a turn finishing then must not lose them (review bot on #38).
    const busy = new pg.Client({ connectionString: adminUrl });
    await busy.connect();
    try {
      await busy.query("begin");
      await busy.query("select pg_advisory_xact_lock(hashtextextended('rift.family:' || $1, 0))", [
        f.household,
      ]);
      await seed(adminUrl, [
        [
          "update app.ai_plans set status = 'signed_out', limited_until = now() + interval '1 hour' where id = $1",
          [plan],
        ],
      ]);
      await busy.query("rollback");
    } finally {
      await busy.end();
    }
    expect(await q("select status from app.ai_plans where id = $1", [plan])).toEqual([
      { status: "signed_out" },
    ]);
  });
});
