import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  boxAccountRemovalsDue,
  boxAccountRemoved,
  boxDestroyed,
  boxDestroyFailed,
  boxesToDestroy,
  boxesWithRemovals,
  boxForTurn,
  ensureMyBox,
  getBox,
  saveBox,
  staleBoxes,
} from "./boxes.js";
import { createDatabase } from "./client.js";
import { type Tx, withSystem, withUser } from "./dal.js";
import {
  leaveFamilyPreview,
  leaveMyFamily,
  removalPlanEffects,
  removeHouseholdMember,
} from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import {
  claimRolledBack,
  HOLD_QUEUE_TIMEOUT_MS,
  holdTestQueue,
  pgErrorOf,
  seed,
  seedUser,
} from "./test/fixtures.js";
import { dueSchoolRefreshes } from "./school.js";
import { browserTaskBoxGone, lostBrowserTasks } from "./vault.js";
import {
  dueHandoverSyncs,
  dueWeekRefreshes,
  storeWeekAccount,
  weekColoursDue,
  weekItems,
} from "./week.js";

/**
 * Leaving a family and removing a member (ADR-0021 as built 2026-10-18): one path in the
 * database. Fictional people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
// Creates browser tasks and runs the lost-task sweep: no other file of this package does so
// meanwhile.
let releaseQueue: (() => Promise<void>) | undefined;
beforeAll(async () => {
  releaseQueue = await holdTestQueue(adminUrl, "browser_tasks");
}, HOLD_QUEUE_TIMEOUT_MS);
afterAll(() => releaseQueue?.());

async function q<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

/** A member with a private WhatsApp chat and a portal session. */
async function person(name: string): Promise<string> {
  const id = await seedUser(adminUrl, name);
  await seed(adminUrl, [
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
      [uuidv7(), `+9998${Math.floor(Math.random() * 1e8)}`, id],
    ],
    [
      "insert into app.web_sessions (id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')",
      [uuidv7(), id, `h-${uuidv7()}`],
    ],
  ]);
  return id;
}

async function join(household: string, userId: string | null, role: string, name?: string) {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, display_name) values ($1, $2, $3, $4, $5)",
      [id, household, userId, role, name ?? null],
    ],
  ]);
  return id;
}

async function plan(owner: string, household: string | null, shared: boolean) {
  await seed(adminUrl, [
    [
      "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household, signed_in_at) values ($1, $2, $3, 'claude', 'connected', $4, now())",
      [uuidv7(), owner, household, shared],
    ],
  ]);
}

const memberId = async (userId: string) =>
  (await q<{ id: string }>("select id from app.household_members where user_id = $1", [userId]))[0]
    ?.id ?? null;

const messages = (userId: string) =>
  q<{ idempotency_key: string; payload: { text: string } }>(
    "select idempotency_key, payload from app.outbox_messages where user_id = $1 order by created_at",
    [userId],
  );

const box = (userId: string) =>
  withUser(db, userId, (tx) =>
    ensureMyBox(tx, { id: uuidv7(), driver: "fake", secretEnvelope: "sealed" }),
  );

const FROM = new Date(Date.now() - 864e5);
const TO = new Date(Date.now() + 8 * 864e5);
const at = (h: number) => new Date(Date.now() + 864e5 + h * 36e5);

/** Maya (admin) with a family: Ravi (co-admin) and Aarav (child), and a box. */
async function family() {
  const maya = await person("Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const ravi = await person("Ravi");
  const aarav = await person("Aarav");
  const raviMember = await join(household, ravi, "co_admin");
  const aaravMember = await join(household, aarav, "child");
  const b = await box(maya);
  return { maya, ravi, aarav, household, raviMember, aaravMember, boxId: b.id };
}

describe("leaving a family (ADR-0021 as built)", () => {
  it("a child leaves: their calendars leave the week, items they own go back, they are told", async () => {
    const f = await family();
    await plan(f.aarav, null, false);
    await withUser(db, f.aarav, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "aarav@example.com",
        from: FROM,
        to: TO,
        ok: true,
        events: [
          {
            id: "a1",
            title: "Football",
            location: null,
            startsAt: at(1),
            endsAt: at(2),
            allDay: false,
          },
        ],
      }),
    );
    await withUser(db, f.maya, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "maya@example.com",
        from: FROM,
        to: TO,
        ok: true,
        events: [
          {
            id: "m1",
            title: "Pickup",
            location: null,
            startsAt: at(3),
            endsAt: at(4),
            allDay: false,
          },
        ],
      }),
    );
    // Maya's pickup was given to Aarav.
    await seed(adminUrl, [
      [
        "update app.week_items set owner_member_id = $1 where household_id = $2 and external_id = 'm1'",
        [f.aaravMember, f.household],
      ],
    ]);
    const [{ revision: before } = { revision: 0 }] = await q<{ revision: number }>(
      "select revision::int as revision from app.live_pages where household_id = $1",
      [f.household],
    );

    const preview = await withUser(db, f.aarav, (tx) => leaveFamilyPreview(tx));
    expect(preview).toMatchObject({
      role: "child",
      canLeave: "yes",
      closes: false,
      myCalendarItems: 1,
      itemsIOwn: 1,
      sharesPlan: false,
    });

    expect(await withUser(db, f.aarav, (tx) => leaveMyFamily(tx, null))).toEqual({
      outcome: "left",
      boxId: f.boxId,
    });
    expect(await memberId(f.aarav)).toBeNull();

    // The week: Aarav's own calendar is gone; the pickup is Maya's again (her calendar's owner).
    const items = await withUser(db, f.maya, (tx) => weekItems(tx, FROM, TO));
    expect(items.map((i) => i.title)).toEqual(["Pickup"]);
    expect(items[0]?.ownerMemberId).toBe(await memberId(f.maya));
    const [{ revision: after } = { revision: 0 }] = await q<{ revision: number }>(
      "select revision::int as revision from app.live_pages where household_id = $1",
      [f.household],
    );
    expect(after).toBeGreaterThan(before);
    expect(await q("select 1 from app.week_sources where user_id = $1", [f.aarav])).toHaveLength(0);

    // Their plan leaves the family's box: it needs signing in again, elsewhere.
    expect(
      await q("select status, household_id from app.ai_plans where owner_user_id = $1", [f.aarav]),
    ).toEqual([{ status: "signed_out", household_id: null }]);
    expect(await withUser(db, f.aarav, (tx) => boxForTurn(tx, "claude"))).toBeNull();
    // Signed out everywhere; the box removal is queued.
    expect(
      await q("select 1 from app.web_sessions where user_id = $1 and revoked_at is null", [
        f.aarav,
      ]),
    ).toHaveLength(0);
    expect(await withSystem(db, (tx) => boxAccountRemovalsDue(tx, f.boxId))).toEqual([f.aarav]);

    // Told in their own chats: Aarav, and the admin.
    expect((await messages(f.aarav)).map((m) => m.payload.text)).toEqual([
      expect.stringMatching(/^You've left your family on Otie\./),
    ]);
    expect((await messages(f.maya)).map((m) => m.payload.text)).toEqual([
      "Aarav left your family on Otie. Their calendars no longer show on the family's week.",
    ]);
    expect(
      await q(
        "select type, data->>'role' as role from app.audit_events where user_id = $1 and type like 'family.%'",
        [f.aarav],
      ),
    ).toEqual([{ type: "family.left", role: "child" }]);

    // Next sign-in: a new, empty family of their own, as its admin.
    const next = await withUser(db, f.aarav, (tx) => ensureMyHousehold(tx));
    expect(next).not.toBe(f.household);
    expect(await q("select role from app.household_members where user_id = $1", [f.aarav])).toEqual(
      [{ role: "admin" }],
    );
  });

  it("a co-admin who shared a plan leaves: it stops being shared and the child loses it", async () => {
    const f = await family();
    await plan(f.ravi, f.household, true);
    expect(await withUser(db, f.aarav, (tx) => boxForTurn(tx, "claude"))).toMatchObject({
      accountUserId: f.ravi,
    });
    expect(await withUser(db, f.ravi, (tx) => leaveFamilyPreview(tx))).toMatchObject({
      role: "co_admin",
      canLeave: "yes",
      sharesPlan: true,
      relying: 2, // Maya and Aarav have no plan of their own
    });
    // Someone relying on it who never messaged Otie has no chat, so nothing is queued for them.
    const nadia = await seedUser(adminUrl, "Nadia");
    await join(f.household, nadia, "child");
    expect((await withUser(db, f.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    expect(await withUser(db, f.aarav, (tx) => boxForTurn(tx, "claude"))).toBeNull();
    expect(
      await q("select shared_with_household from app.ai_plans where owner_user_id = $1", [f.ravi]),
    ).toEqual([{ shared_with_household: false }]);
    expect((await messages(f.aarav)).map((m) => m.payload.text)).toEqual([
      expect.stringMatching(/^Ravi is no longer in your family, so their AI plan isn't shared/),
    ]);
    expect((await messages(f.maya)).map((m) => m.idempotency_key.split(":")[0]).toSorted()).toEqual(
      ["family-left", "family-plan-unshared"],
    );
    expect(await messages(nadia)).toEqual([]);
  });

  it("a parent's school mail leaves the School page; what they filed from chat stays", async () => {
    const f = await family();
    const item = (source: string, ext: string): [string, unknown[]] => [
      "insert into app.school_items (id, household_id, child_member_id, kind, title, source_kind, source_label, source_user_id, external_id) values ($1, $2, $3, 'form', 'Trip form', $4, 'School', $5, $6)",
      [uuidv7(), f.household, f.aaravMember, source, f.ravi, ext],
    ];
    await seed(adminUrl, [
      item("mail", "m-1"),
      item("chat", "c-1"),
      [
        "insert into app.school_mail_seen (id, household_id, user_id, toolkit, account, message_id, label) values ($1, $2, $3, 'gmail', 'ravi@example.com', 'm-1', 'School')",
        [uuidv7(), f.household, f.ravi],
      ],
    ]);
    expect(await withUser(db, f.ravi, (tx) => leaveFamilyPreview(tx))).toMatchObject({
      mySchoolItems: 1,
    });
    expect((await withUser(db, f.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    expect(
      await q("select source_kind from app.school_items where household_id = $1", [f.household]),
    ).toEqual([{ source_kind: "chat" }]);
    expect(await q("select 1 from app.school_mail_seen where user_id = $1", [f.ravi])).toEqual([]);
  });

  it("nobody is told about the plan when another parent's plan is still shared", async () => {
    const f = await family();
    await plan(f.ravi, f.household, true);
    await plan(f.maya, f.household, true);
    expect((await withUser(db, f.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    expect(await messages(f.aarav)).toEqual([]);
  });

  it("the admin hands the admin role to the co-admin in the same step, or can't leave", async () => {
    const f = await family();
    expect(await withUser(db, f.maya, (tx) => leaveFamilyPreview(tx))).toMatchObject({
      role: "admin",
      canLeave: "hand_over",
      closes: false,
      others: 2,
      coAdminMemberId: f.raviMember,
      coAdminName: "Ravi",
    });
    expect((await withUser(db, f.maya, (tx) => leaveMyFamily(tx, null))).outcome).toBe(
      "needs_new_admin",
    );
    expect((await withUser(db, f.maya, (tx) => leaveMyFamily(tx, f.aaravMember))).outcome).toBe(
      "needs_new_admin",
    );
    expect(await memberId(f.maya)).not.toBeNull();

    expect((await withUser(db, f.maya, (tx) => leaveMyFamily(tx, f.raviMember))).outcome).toBe(
      "left",
    );
    expect(
      await q(
        "select user_id, role from app.household_members where household_id = $1 and user_id is not null order by role",
        [f.household],
      ),
    ).toEqual([
      { user_id: f.ravi, role: "admin" },
      { user_id: f.aarav, role: "child" },
    ]);
    expect((await messages(f.ravi)).map((m) => m.payload.text)).toEqual([
      "Maya left your family on Otie and made you its admin. You can invite a co-admin on Family and access.",
    ]);
    expect((await messages(f.aarav)).map((m) => m.payload.text)).toEqual([
      "Maya left your family on Otie. Ravi is its admin now.",
    ]);
    expect(
      await q(
        "select type from app.audit_events where user_id = $1 and type = 'family.admin_handed_over'",
        [f.maya],
      ),
    ).toHaveLength(1);
  });

  it("the admin with others and no co-admin must remove them first", async () => {
    const maya = await person("Maya");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    const aarav = await person("Aarav");
    await join(household, aarav, "child");
    expect(await withUser(db, maya, (tx) => leaveFamilyPreview(tx))).toMatchObject({
      canLeave: "remove_members_first",
      coAdminMemberId: null,
    });
    expect((await withUser(db, maya, (tx) => leaveMyFamily(tx, null))).outcome).toBe(
      "remove_members_first",
    );
    expect(await memberId(maya)).not.toBeNull();
  });

  it("the admin alone (child profiles aside) closes the family", async () => {
    const maya = await person("Maya");
    const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
    await join(household, null, "child_profile", "Ishaan");
    await seed(adminUrl, [
      [
        "insert into app.household_invites (id, household_id, token_hash, role, invitee_name, invited_by, expires_at) values ($1, $2, $3, 'child', 'Zara', $4, now() + interval '1 day')",
        [uuidv7(), household, `t-${uuidv7()}`, maya],
      ],
    ]);
    expect(await withUser(db, maya, (tx) => leaveFamilyPreview(tx))).toMatchObject({
      canLeave: "yes",
      closes: true,
      others: 0,
      childProfiles: 1,
    });
    expect((await withUser(db, maya, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    expect(
      await q("select 1 from app.household_members where household_id = $1", [household]),
    ).toHaveLength(0);
    expect(
      await q(
        "select 1 from app.household_invites where household_id = $1 and revoked_at is null",
        [household],
      ),
    ).toHaveLength(0);
    const [h] = await q<{ closed_at: Date | null }>(
      "select closed_at from app.households where id = $1",
      [household],
    );
    expect(h?.closed_at).toBeInstanceOf(Date);
    expect(
      await q("select type from app.audit_events where user_id = $1 and type = 'family.closed'", [
        maya,
      ]),
    ).toHaveLength(1);
    expect((await messages(maya))[0]?.payload.text).toMatch(/^You've closed your family on Otie\./);
  });

  it("someone in no family can't leave", async () => {
    const nobody = await person("Nobody");
    expect(await withUser(db, nobody, (tx) => leaveFamilyPreview(tx))).toBeNull();
    expect((await withUser(db, nobody, (tx) => leaveMyFamily(tx, null))).outcome).toBe(
      "not_member",
    );
  });
});

describe("removing a member (same path)", () => {
  it("unshares their plan, queues the box sign-in removal, signs them out and tells them", async () => {
    const f = await family();
    await plan(f.ravi, f.household, true);
    // The remove confirm screen: Maya and Aarav use Ravi's plan; only parents see this.
    expect(await withUser(db, f.maya, (tx) => removalPlanEffects(tx))).toEqual([
      { memberId: f.raviMember, relying: 2, meRelying: true },
    ]);
    expect(await withUser(db, f.aarav, (tx) => removalPlanEffects(tx))).toEqual([]);
    expect(await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, f.raviMember))).toEqual({
      ok: true,
      boxId: f.boxId,
    });
    expect(await withUser(db, f.aarav, (tx) => boxForTurn(tx, "claude"))).toBeNull();
    expect(
      await q("select status, shared_with_household from app.ai_plans where owner_user_id = $1", [
        f.ravi,
      ]),
    ).toEqual([{ status: "signed_out", shared_with_household: false }]);
    expect(
      await q("select 1 from app.web_sessions where user_id = $1 and revoked_at is null", [f.ravi]),
    ).toHaveLength(0);
    expect(await withSystem(db, (tx) => boxAccountRemovalsDue(tx, f.boxId))).toEqual([f.ravi]);
    expect((await messages(f.ravi)).map((m) => m.payload.text)).toEqual([
      expect.stringMatching(/^Maya removed you from your family on Otie\./),
    ]);
    // Maya removed the person whose plan she used: she is told she needs her own too.
    expect((await messages(f.maya)).map((m) => m.payload.text)).toEqual([
      expect.stringMatching(/^Ravi is no longer in your family, so their AI plan isn't shared/),
    ]);
    expect((await messages(f.aarav)).map((m) => m.payload.text)).toEqual([
      expect.stringMatching(/^Ravi is no longer in your family, so their AI plan isn't shared/),
    ]);
  });

  it("the co-admin removing a child tells the admin; nobody removes the admin or themself", async () => {
    const f = await family();
    const mayaMember = await memberIdOf(f.maya);
    expect(await withUser(db, f.ravi, (tx) => removeHouseholdMember(tx, mayaMember))).toMatchObject(
      { ok: false },
    );
    expect(
      await withUser(db, f.ravi, (tx) => removeHouseholdMember(tx, f.raviMember)),
    ).toMatchObject({ ok: false });
    expect(
      await withUser(db, f.aarav, (tx) => removeHouseholdMember(tx, f.raviMember)).catch(
        (e: unknown) => (e as Error).name,
      ),
    ).toBe("FamilyError");
    expect((await withUser(db, f.ravi, (tx) => removeHouseholdMember(tx, f.aaravMember))).ok).toBe(
      true,
    );
    expect((await messages(f.maya)).map((m) => m.payload.text)).toEqual([
      "Ravi removed Aarav from your family on Otie.",
    ]);
  });

  it("removes a child profile without a box or a message", async () => {
    const f = await family();
    const profile = await join(f.household, null, "child_profile", "Ishaan");
    expect(await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, profile))).toEqual({
      ok: true,
      boxId: null,
    });
  });
});

const memberIdOf = async (userId: string): Promise<string> => (await memberId(userId)) ?? "";

describe("box sign-in removals (system)", () => {
  it("lists running boxes with removals, records them once, and drops anyone who came back", async () => {
    const f = await family();
    await withUser(db, f.aarav, (tx) => leaveMyFamily(tx, null));
    await withUser(db, f.ravi, (tx) => leaveMyFamily(tx, null));
    expect(await withSystem(db, (tx) => boxesWithRemovals(tx))).not.toContainEqual(
      expect.objectContaining({ id: f.boxId }),
    ); // still `new`: applied when it starts
    await seed(adminUrl, [["update app.boxes set status = 'running' where id = $1", [f.boxId]]]);
    expect((await withSystem(db, (tx) => boxesWithRemovals(tx))).map((b) => b.id)).toContain(
      f.boxId,
    );

    // Ravi comes back before the box got to it: his new sign-in must stay.
    await join(f.household, f.ravi, "co_admin");
    expect(await withSystem(db, (tx) => boxAccountRemovalsDue(tx, f.boxId))).toEqual([f.aarav]);

    await withSystem(db, (tx) => boxAccountRemoved(tx, f.boxId, f.aarav, false));
    expect(await withSystem(db, (tx) => boxAccountRemovalsDue(tx, f.boxId))).toEqual([f.aarav]);
    await withSystem(db, (tx) => boxAccountRemoved(tx, f.boxId, f.aarav, true));
    expect(await withSystem(db, (tx) => boxAccountRemovalsDue(tx, f.boxId))).toEqual([]);
    expect(
      await q(
        "select outcome, attempts from app.box_account_removals where box_id = $1 order by requested_at",
        [f.boxId],
      ),
    ).toEqual([
      { outcome: "removed", attempts: 2 },
      { outcome: "rejoined", attempts: 0 },
    ]);
    expect(
      await q(
        "select 1 from app.audit_events where user_id = $1 and type = 'box.account_removed'",
        [f.aarav],
      ),
    ).toHaveLength(1);
  });

  it("is system-only: the app role can't read the queue", async () => {
    const f = await family();
    expect(
      await pgErrorOf(
        withUser(db, f.maya, (tx) => tx.execute(sql`select * from app.box_account_removals`)),
      ),
    ).toMatch(/permission denied/);
  });
});

/** A claiming sweep, rolled back and serialised with other test files' claims. */
const peek = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => claimRolledBack(db, fn);

const summaryRoutine = (userId: string): [string, unknown[]] => [
  "insert into app.routines (id, user_id, template_slug, template_version, name, time_zone, manifest, status, next_run_at) values ($1, $2, 'daily-summary', 1, 'Daily summary', 'Asia/Kolkata', '{}', 'active', now() + interval '1 hour')",
  [uuidv7(), userId],
];
const routineStatus = async (userId: string) =>
  (
    await q<{ status: string; next_run_at: Date | null }>(
      "select status, next_run_at from app.routines where user_id = $1 and template_slug = 'daily-summary'",
      [userId],
    )
  )[0];

describe("a closed family is inert", () => {
  it("the lone admin closes: no sweeps, stale wakes or turns reach it, and their summary pauses", async () => {
    const priya = await person("Priya");
    const household = await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const kabir = await join(household, null, "child_profile", "Kabir");
    await plan(priya, household, true);
    const b = await box(priya);
    await seed(adminUrl, [
      [
        "insert into app.school_feeds (id, household_id, child_member_id, url_envelope, url_hash, host, added_by) values ($1, $2, $3, 'sealed', $4, 'school.example.com', $5)",
        [uuidv7(), household, kabir, `h-${uuidv7()}`, priya],
      ],
      ["update app.conversations set last_message_at = now() where user_id = $1", [priya]],
      [
        "update app.boxes set status = 'stopped', last_used_at = now() - interval '30 days' where id = $1",
        [b.id],
      ],
      summaryRoutine(priya),
    ]);
    expect(await peek((tx) => dueWeekRefreshes(tx, 1000))).toContain(household);
    expect(await peek((tx) => dueSchoolRefreshes(tx, 1000))).toContain(household);

    expect((await withUser(db, priya, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    expect(await peek((tx) => dueWeekRefreshes(tx, 1000))).not.toContain(household);
    expect(await peek((tx) => dueSchoolRefreshes(tx, 1000))).not.toContain(household);
    expect(
      (await withSystem(db, (tx) => staleBoxes(tx, new Date()))).map((x) => x.id),
    ).not.toContain(b.id);
    expect(await routineStatus(priya)).toEqual({ status: "paused", next_run_at: null });
    // Her next turn starts a family of her own (once she connects her plan again): never the old box.
    await seed(adminUrl, [
      ["update app.ai_plans set status = 'connected' where owner_user_id = $1", [priya]],
    ]);
    const next = await withUser(db, priya, (tx) => boxForTurn(tx, "claude"));
    expect(next?.boxId ?? null).not.toBe(b.id);
  });

  it("each household-keyed path checks closed_at, even with members left (defence in depth)", async () => {
    const f = await family();
    await plan(f.ravi, f.household, true);
    await withUser(db, f.maya, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "maya@example.com",
        from: FROM,
        to: TO,
        ok: true,
        events: [
          {
            id: "m1",
            title: "Swim",
            location: null,
            startsAt: at(1),
            endsAt: at(2),
            allDay: false,
          },
        ],
      }),
    );
    const [item] = await q<{ id: string }>(
      "select id from app.week_items where household_id = $1",
      [f.household],
    );
    const handover = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.week_handovers (id, household_id, item_id, to_member_id, status, sync, answered_at) values ($1, $2, $3, $4, 'accepted', 'pending', now())",
        [handover, f.household, item?.id, f.raviMember],
      ],
      [
        "insert into app.live_pages (household_id, kind, refresh_requested_at) values ($1, 'week', now()), ($1, 'school', now()) on conflict (household_id, kind) do update set refresh_requested_at = now(), refresh_claimed_at = null",
        [f.household],
      ],
      [
        "update app.boxes set status = 'stopped', last_used_at = now() - interval '30 days' where id = $1",
        [f.boxId],
      ],
    ]);
    const stale = async () =>
      (await withSystem(db, (tx) => staleBoxes(tx, new Date()))).map((x) => x.id);
    expect(await peek((tx) => dueWeekRefreshes(tx, 1000))).toContain(f.household);
    expect(await peek((tx) => dueSchoolRefreshes(tx, 1000))).toContain(f.household);
    expect(await peek((tx) => dueHandoverSyncs(tx, 1000))).toContain(handover);
    expect(await stale()).toContain(f.boxId);
    expect(await withUser(db, f.aarav, (tx) => boxForTurn(tx, "claude"))).toMatchObject({
      boxId: f.boxId,
    });

    await seed(adminUrl, [
      ["update app.households set closed_at = now() where id = $1", [f.household]],
    ]);
    expect(await peek((tx) => dueWeekRefreshes(tx, 1000))).not.toContain(f.household);
    expect(await peek((tx) => dueSchoolRefreshes(tx, 1000))).not.toContain(f.household);
    expect(await peek((tx) => dueHandoverSyncs(tx, 1000))).not.toContain(handover);
    expect(await withSystem(db, (tx) => weekColoursDue(tx, f.household, 10))).toEqual([]);
    expect(await stale()).not.toContain(f.boxId);
    expect(await withUser(db, f.aarav, (tx) => boxForTurn(tx, "claude"))).toBeNull();
  });
});

describe("leaving pauses the family daily summary", () => {
  it("a removed member's summary pauses; the summary sync turns it on in their next family", async () => {
    const f = await family();
    await seed(adminUrl, [summaryRoutine(f.ravi)]);
    expect((await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, f.raviMember))).ok).toBe(
      true,
    );
    expect(await routineStatus(f.ravi)).toEqual({ status: "paused", next_run_at: null });
  });
});

const due = async (id: string) =>
  (await withSystem(db, (tx) => boxesToDestroy(tx, 1000))).some((b) => b.id === id);

describe("closing deletes the family's box (ADR-0021 as built)", () => {
  it("queues it in the close, retries with backoff, then clears the row, closes removals, audits", async () => {
    const priya = await person("Priya");
    await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    await plan(priya, null, false);
    const b = await box(priya);
    await withSystem(db, (tx) =>
      saveBox(tx, b.id, {
        status: "running",
        externalId: "sbx-1",
        endpoint: "https://box.example.com",
        workspaceRoot: "/w",
      }),
    );
    expect(await due(b.id)).toBe(false);

    expect((await withUser(db, priya, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    expect(await due(b.id)).toBe(true);
    // Being destroyed: only a stop may be recorded; nothing revives it.
    await withSystem(db, (tx) => saveBox(tx, b.id, { status: "stopped" }));
    await withSystem(db, (tx) => saveBox(tx, b.id, { status: "running", endpoint: "https://x" }));
    expect(await withSystem(db, (tx) => getBox(tx, b.id))).toMatchObject({
      status: "stopped",
      endpoint: "https://box.example.com",
    });

    expect(await withSystem(db, (tx) => boxDestroyFailed(tx, b.id, "BoatApiError:503"))).toBe(1);
    expect(await due(b.id)).toBe(false); // backoff: a minute after the first failure
    expect(
      await q("select destroy_attempts, destroy_error from app.boxes where id = $1", [b.id]),
    ).toEqual([{ destroy_attempts: 1, destroy_error: "BoatApiError:503" }]);
    await q(
      "update app.boxes set destroy_last_attempt_at = now() - interval '2 minutes' where id = $1",
      [b.id],
    );
    expect(await due(b.id)).toBe(true);

    await withSystem(db, (tx) => boxDestroyed(tx, b.id));
    expect(await withSystem(db, (tx) => getBox(tx, b.id))).toMatchObject({
      status: "destroyed",
      endpoint: null,
      workspaceRoot: null,
    });
    expect(await due(b.id)).toBe(false);
    expect(
      await q("select 1 from app.box_account_removals where box_id = $1 and done_at is null", [
        b.id,
      ]),
    ).toEqual([]);
    expect(
      await q<{ data: Record<string, unknown> }>(
        "select data from app.audit_events where type = 'box.destroyed' and data->>'box' = $1",
        [b.id],
      ),
    ).toEqual([{ data: expect.objectContaining({ reason: "family_closed", attempts: 2 }) }]);
    await withSystem(db, (tx) => saveBox(tx, b.id, { status: "running" }));
    expect((await withSystem(db, (tx) => getBox(tx, b.id)))?.status).toBe("destroyed");
  });

  it("ends the family's portal reads, and a running read's browser VM is still destroyed", async () => {
    const priya = await person("Priya");
    const household = await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const kabir = await join(household, null, "child_profile", "Kabir");
    const item = uuidv7();
    const task = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.vault_items (id, household_id, member_id, platform, origin, label, added_by) values ($1, $2, $3, 'other', 'https://portal.example.com', 'Kabir portal', $4)",
        [item, household, kabir, priya],
      ],
      [
        "insert into app.browser_tasks (id, household_id, item_id, requested_by, state, box_ref, lease_until, started_at) values ($1, $2, $3, $4, 'running', 'vm-kabir-1', now() + interval '5 minutes', now())",
        [task, household, item, priya],
      ],
    ]);
    expect((await withUser(db, priya, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
    // The read went with Kabir's profile; its VM is kept for the lost-task sweep.
    expect(await q("select 1 from app.browser_tasks where id = $1", [task])).toEqual([]);
    const lost = () => withSystem(db, (tx) => lostBrowserTasks(tx, 50));
    expect(await lost()).not.toContainEqual({ taskId: task, boxRef: "vm-kabir-1" }); // runner first
    await q("update app.browser_vm_leftovers set created_at = '2000-01-01' where task_id = $1", [
      task,
    ]);
    expect(await lost()).toContainEqual({ taskId: task, boxRef: "vm-kabir-1" });
    await withSystem(db, (tx) => browserTaskBoxGone(tx, task));
    expect(await lost()).not.toContainEqual({ taskId: task, boxRef: "vm-kabir-1" });
  });

  it("leaving or removal never queues the box", async () => {
    const f = await family();
    expect((await withUser(db, f.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    expect(await due(f.boxId)).toBe(false);
  });
});
