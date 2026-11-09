import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  answerInviteRenewal,
  askInviteRenewal,
  createHouseholdInvite,
  FamilyError,
  householdInvitePreview,
  type InviteRole,
  redeemHouseholdInvite,
  removeHouseholdMember,
  resendHouseholdInvite,
  revokeHouseholdInvite,
  saveChildProfile,
  setHouseholdName,
} from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { aiPlans, householdInvites, householdMembers, outboxMessages } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const WEEK = 7 * 24 * 60 * 60;
const newToken = () => {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token).digest("hex") };
};

/** Maya starts a family (admin); returns her id and household. */
async function startFamily(name = "Maya") {
  const admin = await seedUser(adminUrl, name);
  const household = await withUser(db, admin, (tx) => ensureMyHousehold(tx));
  return { admin, household };
}

async function invite(by: string, role: InviteRole, name: string, memberId: string | null = null) {
  const t = newToken();
  const id = uuidv7();
  await withUser(db, by, (tx) =>
    createHouseholdInvite(tx, {
      id,
      tokenHash: t.hash,
      role,
      inviteeName: name,
      memberId,
      ttlSeconds: WEEK,
    }),
  );
  return { id, ...t };
}

const redeem = (userId: string, hash: string) =>
  withUser(db, userId, (tx) => redeemHouseholdInvite(tx, hash));

const preview = (hash: string) => withSystem(db, (tx) => householdInvitePreview(tx, hash));

async function familyError(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    if (e instanceof FamilyError) return e.reason;
    throw e;
  }
  throw new Error("expected a FamilyError");
}

describe("families (ADR-0021)", () => {
  it("makes the person who starts a family its admin, once", async () => {
    const { admin, household } = await startFamily();
    expect(await withUser(db, admin, (tx) => ensureMyHousehold(tx))).toBe(household);
    const rows = await withUser(db, admin, (tx) => tx.select().from(householdMembers));
    expect(rows).toEqual([expect.objectContaining({ userId: admin, role: "admin" })]);
  });

  it("allows one owner, any number of co-admins, and unique colours", async () => {
    const { household } = await startFamily();
    const [a, b] = [await seedUser(adminUrl, "A"), await seedUser(adminUrl, "B")];
    const insert = (user: string, role: string, colour: string | null = null) =>
      seed(adminUrl, [
        [
          "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, $4, $5)",
          [uuidv7(), household, user, role, colour],
        ],
      ]);
    expect(await pgErrorOf(insert(a, "admin"))).toMatch(/one_admin/);
    await insert(a, "co_admin", "sage");
    await insert(b, "co_admin");
    const c = await seedUser(adminUrl, "C");
    expect(await pgErrorOf(insert(c, "child", "sage"))).toMatch(/colour_uq/);
    expect(await pgErrorOf(insert(b, "child_profile"))).toMatch(/profile_shape/);
  });

  it("keeps a person in one family", async () => {
    const one = await startFamily();
    const other = await startFamily("Lin");
    expect(
      await pgErrorOf(
        seed(adminUrl, [
          [
            "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'child')",
            [uuidv7(), other.household, one.admin],
          ],
        ]),
      ),
    ).toMatch(/household_members_user_uq/);
  });

  it("lets members change only their own colour and style", async () => {
    const { admin, household } = await startFamily();
    const kid = await seedUser(adminUrl, "Aarav");
    const k = await invite(admin, "child", "Aarav");
    expect((await redeem(kid, k.hash)).outcome).toBe("joined");
    await withUser(db, kid, (tx) =>
      tx
        .update(householdMembers)
        .set({ colour: "coral", style: "study_buddy" })
        .where(eq(householdMembers.userId, kid)),
    );
    // Someone else's row: RLS updates nothing.
    await withUser(db, kid, (tx) =>
      tx.update(householdMembers).set({ colour: "gold" }).where(eq(householdMembers.userId, admin)),
    );
    const rows = await withUser(db, admin, (tx) =>
      tx.select().from(householdMembers).where(eq(householdMembers.householdId, household)),
    );
    expect(rows.find((r) => r.userId === kid)).toMatchObject({ colour: "coral", role: "child" });
    expect(rows.find((r) => r.userId === admin)?.colour).toBeNull();
    // Not their role (column grant).
    expect(
      await pgErrorOf(
        withUser(db, kid, (tx) =>
          tx
            .update(householdMembers)
            .set({ role: "admin" })
            .where(eq(householdMembers.userId, kid)),
        ),
      ),
    ).toMatch(/permission denied/);
    // A parent's style can't be the study buddy.
    expect(
      await pgErrorOf(
        withUser(db, admin, (tx) =>
          tx
            .update(householdMembers)
            .set({ style: "study_buddy" })
            .where(eq(householdMembers.userId, admin)),
        ),
      ),
    ).toMatch(/study_buddy/);
  });
});

describe("invites (ADR-0021)", () => {
  it("previews and redeems once, for the signed-in person", async () => {
    const { admin, household } = await startFamily();
    await withUser(db, admin, (tx) => setHouseholdName(tx, "The Chauhans"));
    const arjun = await seedUser(adminUrl, "Arjun");
    const inv = await invite(admin, "co_admin", "Arjun");
    expect(await preview(inv.hash)).toMatchObject({
      householdName: "The Chauhans",
      inviterName: "Maya",
      inviteeName: "Arjun",
      role: "co_admin",
      status: "valid",
      memberNames: ["Maya"],
    });
    expect(await preview(newToken().hash)).toBeNull();
    expect(await redeem(arjun, inv.hash)).toEqual({ outcome: "joined", householdId: household });
    expect(await redeem(arjun, inv.hash)).toEqual({
      outcome: "already_member",
      householdId: household,
    });
    const other = await seedUser(adminUrl, "Other");
    expect((await redeem(other, inv.hash)).outcome).toBe("used");
    expect((await preview(inv.hash))?.status).toBe("used");
    const members = await withUser(db, arjun, (tx) => tx.select().from(householdMembers));
    expect(members.map((m) => m.role).toSorted()).toEqual(["admin", "co_admin"]);
  });

  it("refuses expired and revoked invites, and resends with a new link", async () => {
    const { admin } = await startFamily();
    const kid = await seedUser(adminUrl, "Aarav");
    const expired = await invite(admin, "child", "Aarav");
    await seed(adminUrl, [
      [
        "update app.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
        [expired.id],
      ],
    ]);
    expect((await redeem(kid, expired.hash)).outcome).toBe("expired");
    expect((await preview(expired.hash))?.status).toBe("expired");

    const revoked = await invite(admin, "child", "Aarav");
    expect(await withUser(db, admin, (tx) => revokeHouseholdInvite(tx, revoked.id))).toBe(true);
    expect((await redeem(kid, revoked.hash)).outcome).toBe("revoked");

    const fresh = newToken();
    const freshId = uuidv7();
    expect(
      await withUser(db, admin, (tx) =>
        resendHouseholdInvite(tx, {
          id: expired.id,
          newId: freshId,
          newTokenHash: fresh.hash,
          ttlSeconds: WEEK,
        }),
      ),
    ).toBe(true);
    expect((await preview(expired.hash))?.status).toBe("revoked");
    expect((await redeem(kid, fresh.hash)).outcome).toBe("joined");
  });

  it("refuses people already in a family with others, and moves people alone in theirs", async () => {
    const one = await startFamily();
    const two = await startFamily("Lin");
    const inv = await invite(two.admin, "child", "Mei");
    const kid = await seedUser(adminUrl, "Mei");
    const kidInvite = await invite(one.admin, "child", "Mei");
    expect((await redeem(kid, kidInvite.hash)).outcome).toBe("joined");
    expect((await redeem(kid, inv.hash)).outcome).toBe("in_other_family");

    // Arjun started sign-up himself (a family of one) before Maya's invite came.
    const arjun = await startFamily("Arjun");
    await seed(adminUrl, [
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household) values ($1, $2, $3, 'claude', 'connected', true)",
        [uuidv7(), arjun.admin, arjun.household],
      ],
    ]);
    const co = await invite(one.admin, "co_admin", "Arjun");
    expect(await redeem(arjun.admin, co.hash)).toEqual({
      outcome: "joined",
      householdId: one.household,
    });
    const [plan] = await withUser(db, arjun.admin, (tx) => tx.select().from(aiPlans));
    expect(plan).toMatchObject({ sharedWithHousehold: false, householdId: null });
  });

  it("lets any parent invite co-admins, adults and children (ADR-0035)", async () => {
    const { admin } = await startFamily();
    const first = await invite(admin, "co_admin", "Arjun");
    const second = await invite(admin, "co_admin", "Ravi");
    const arjun = await seedUser(adminUrl, "Arjun");
    const ravi = await seedUser(adminUrl, "Ravi");
    expect((await redeem(arjun, first.hash)).outcome).toBe("joined");
    expect((await redeem(ravi, second.hash)).outcome).toBe("joined");
    // A co-admin invites a co-admin and an adult too; an adult invites nobody.
    const third = await seedUser(adminUrl, "Third");
    expect((await redeem(third, (await invite(arjun, "co_admin", "Third")).hash)).outcome).toBe(
      "joined",
    );
    const grown = await seedUser(adminUrl, "Kabir");
    expect((await redeem(grown, (await invite(ravi, "adult", "Kabir")).hash)).outcome).toBe(
      "joined",
    );
    expect(await familyError(invite(grown, "child", "Ethan"))).toBe("not_allowed");
    // A child can't invite anyone.
    const kid = await seedUser(adminUrl, "Aarav");
    expect((await redeem(kid, (await invite(arjun, "child", "Aarav")).hash)).outcome).toBe(
      "joined",
    );
    expect(await familyError(invite(kid, "child", "Ethan"))).toBe("not_allowed");
  });

  it("shows invites to the parents who run the family only", async () => {
    const { admin } = await startFamily();
    const outsider = await startFamily("Lin");
    const inv = await invite(admin, "child", "Aarav");
    const kid = await seedUser(adminUrl, "Aarav");
    expect((await redeem(kid, inv.hash)).outcome).toBe("joined");
    await invite(admin, "child", "Ethan");
    expect(await withUser(db, admin, (tx) => tx.select().from(householdInvites))).toHaveLength(2);
    expect(await withUser(db, kid, (tx) => tx.select().from(householdInvites))).toEqual([]);
    expect(await withUser(db, outsider.admin, (tx) => tx.select().from(householdInvites))).toEqual(
      [],
    );
  });

  it("turns a child profile into a member with a phone", async () => {
    const { admin } = await startFamily();
    const profile = uuidv7();
    await withUser(db, admin, (tx) =>
      saveChildProfile(tx, {
        id: profile,
        name: "Ethan",
        age: 5,
        schoolLevel: "K2",
        colour: "sky",
      }),
    );
    const inv = await invite(admin, "child", "Ethan", profile);
    const ethan = await seedUser(adminUrl, "Ethan");
    expect((await redeem(ethan, inv.hash)).outcome).toBe("joined");
    const [row] = await withUser(db, ethan, (tx) =>
      tx.select().from(householdMembers).where(eq(householdMembers.id, profile)),
    );
    expect(row).toMatchObject({ userId: ethan, role: "child", colour: "sky", schoolLevel: "K2" });
  });

  it("removes members, never the admin, and stops their plans being shared", async () => {
    const { admin } = await startFamily();
    const arjun = await seedUser(adminUrl, "Arjun");
    expect((await redeem(arjun, (await invite(admin, "co_admin", "Arjun")).hash)).outcome).toBe(
      "joined",
    );
    const [me] = await withUser(db, admin, (tx) =>
      tx.select().from(householdMembers).where(eq(householdMembers.userId, admin)),
    );
    const [co] = await withUser(db, admin, (tx) =>
      tx.select().from(householdMembers).where(eq(householdMembers.userId, arjun)),
    );
    expect(
      await withUser(db, arjun, (tx) => removeHouseholdMember(tx, me?.id ?? "")),
    ).toMatchObject({ ok: false });
    expect(
      await withUser(db, admin, (tx) => removeHouseholdMember(tx, me?.id ?? "")),
    ).toMatchObject({ ok: false });
    expect(
      await withUser(db, admin, (tx) => removeHouseholdMember(tx, co?.id ?? "")),
    ).toMatchObject({ ok: true });
    expect(await withUser(db, arjun, (tx) => tx.select().from(householdMembers))).toEqual([]);
  });

  it("lets only a parent share a plan with the family", async () => {
    const { admin, household } = await startFamily();
    const kid = await seedUser(adminUrl, "Aarav");
    expect((await redeem(kid, (await invite(admin, "child", "Aarav")).hash)).outcome).toBe(
      "joined",
    );
    const share = (owner: string) =>
      withUser(db, owner, (tx) =>
        tx.insert(aiPlans).values({
          id: uuidv7(),
          ownerUserId: owner,
          householdId: household,
          provider: "claude",
          status: "connected",
          sharedWithHousehold: true,
        }),
      );
    expect(await pgErrorOf(share(kid))).toMatch(/only a parent/);
    await share(admin);
    // The child runs on the parent's shared plan.
    expect(await withUser(db, kid, (tx) => tx.select().from(aiPlans))).toHaveLength(1);
  });
});

describe("an expired invite (Flow E6)", () => {
  it("asks the inviter once in their chat, and their yes makes a new link", async () => {
    const { admin } = await startFamily();
    const conversation = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
        [conversation, `+9997${Math.floor(Math.random() * 1e7)}`, admin],
      ],
    ]);
    const inv = await invite(admin, "co_admin", "Arjun");
    const ask = () =>
      withSystem(db, (tx) =>
        askInviteRenewal(tx, {
          tokenHash: inv.hash,
          outboxId: uuidv7(),
          payload: { text: "Arjun tried an invite that expired. Send a new link?" },
        }),
      );
    expect(await ask()).toBe(false); // still valid: nothing to ask
    await seed(adminUrl, [
      [
        "update app.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
        [inv.id],
      ],
    ]);
    expect(await ask()).toBe(true);
    expect(await ask()).toBe(false); // once per invite
    const queued = await withUser(db, admin, (tx) => tx.select().from(outboxMessages));
    expect(queued).toEqual([
      expect.objectContaining({
        conversationId: conversation,
        idempotencyKey: `invite-renewal:${inv.id}`,
      }),
    ]);

    const fresh = newToken();
    const answer = (userId: string, yes: boolean) =>
      withSystem(db, (tx) =>
        answerInviteRenewal(tx, {
          userId,
          yes,
          newId: uuidv7(),
          newTokenHash: fresh.hash,
          ttlSeconds: WEEK,
        }),
      );
    const stranger = await seedUser(adminUrl, "Stranger");
    expect(await answer(stranger, true)).toBeNull();
    expect(await answer(admin, true)).toEqual({ inviteeName: "Arjun", renewed: true, full: false });
    expect(await answer(admin, true)).toBeNull(); // answered
    expect((await preview(fresh.hash))?.status).toBe("valid");
    expect((await preview(inv.hash))?.status).toBe("revoked");
    const arjun = await seedUser(adminUrl, "Arjun");
    expect((await redeem(arjun, inv.hash)).outcome).toBe("revoked");
    expect((await redeem(arjun, fresh.hash)).outcome).toBe("joined");
  });
});
