import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import pgClient from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { leaveMyFamily, removeHouseholdMember } from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import {
  HOLD_QUEUE_TIMEOUT_MS,
  holdTestQueue,
  pgErrorOf,
  seed,
  seedUser,
} from "./test/fixtures.js";
import {
  browserCheckPassed,
  browserTaskView,
  claimBrowserTasks,
  finishBrowserTask,
  leaseBrowserTask,
  lostBrowserTasks,
  openBrowserCheck,
  schoolPortalItemsFor,
  schoolPortalState,
  type StoreVaultItem,
  vaultActivityMine,
  vaultCheckView,
  VaultError,
  vaultFill,
  vaultItemsMine,
  vaultLoginsForModel,
  vaultReadTarget,
  vaultRemoveItem,
  vaultRequestRead,
  vaultSetPaused,
  vaultSetUseBy,
  vaultStateMine,
  vaultStoreItem,
  vaultVerifyItem,
} from "./vault.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
// Creates and claims browser tasks: no other file of this package does so meanwhile.
let releaseQueue: (() => Promise<void>) | undefined;
beforeAll(async () => {
  releaseQueue = await holdTestQueue(adminUrl, "browser_tasks");
}, HOLD_QUEUE_TIMEOUT_MS);
afterAll(() => releaseQueue?.());

const MIMS = "https://vle.learning.moe.edu.sg";
/** Stands in for an envelope: the database never sees anything but what the vault service made. */
const ENVELOPE = '{"v":1,"k":"dev-local","w":"x","i":"y","c":"z","t":"t"}';

/** Maya (admin) with Ravi (co-admin), Aarav (child with a phone) and Mira (child profile). */
async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const ravi = await seedUser(adminUrl, "Ravi");
  const aaravUser = await seedUser(adminUrl, "Aarav");
  const [raviMember, aarav, mira] = [uuidv7(), uuidv7(), uuidv7()];
  const chat = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role, display_name)
       values ($1, $2, $3, 'co_admin', null), ($4, $2, $5, 'child', null),
              ($6, $2, null, 'child_profile', 'Mira')`,
      [raviMember, household, ravi, aarav, aaravUser, mira],
    ],
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
      [chat, `+9991${Math.floor(Math.random() * 1e8)}`, maya],
    ],
  ]);
  const [mayaMember] = (
    await withUser(db, maya, (tx) =>
      tx.execute(sql`select id from app.household_members where user_id = ${maya}`),
    )
  ).rows as Array<{ id: string }>;
  return {
    maya,
    ravi,
    aaravUser,
    household,
    aarav,
    mira,
    raviMember,
    mayaMember: mayaMember!.id,
    chat,
  };
}

type Family = Awaited<ReturnType<typeof family>>;

const item = (f: Family, over: Partial<StoreVaultItem> = {}): StoreVaultItem => ({
  id: uuidv7(),
  nonce: uuidv7(),
  householdId: f.household,
  memberId: f.aarav,
  platform: "mims",
  origin: MIMS,
  label: "MIMS",
  usernameHint: "aa•••",
  envelope: ENVELOPE,
  useBy: "parents",
  ...over,
});

async function reason(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    if (e instanceof VaultError) return e.reason;
    throw e;
  }
  throw new Error("expected a VaultError");
}

async function startTask(f: Family, itemId: string) {
  const taskId = await withUser(db, f.maya, (tx) => vaultRequestRead(tx, itemId, uuidv7()));
  const claimed = await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
  return { taskId, claimed: claimed.find((c) => c.taskId === taskId) };
}

describe("vault items (ADR-0017)", () => {
  it("lets a parent add a child's school login; children and other families see nothing", async () => {
    const f = await family();
    const i = item(f);
    expect(await withUser(db, f.maya, (tx) => vaultStoreItem(tx, i))).toBe("added");
    const mine = await withUser(db, f.ravi, (tx) => vaultItemsMine(tx));
    expect(mine).toEqual([
      expect.objectContaining({
        id: i.id,
        memberId: f.aarav,
        memberName: "Aarav",
        platform: "mims",
        hasSecret: true,
        useBy: "parents",
        mayDo: ["read"],
        addedByMe: false,
      }),
    ]);
    expect(await reason(withUser(db, f.aaravUser, (tx) => vaultItemsMine(tx)))).toBe("not_allowed");
    expect(await reason(withUser(db, f.aaravUser, (tx) => vaultStoreItem(tx, item(f))))).toBe(
      "not_allowed",
    );
    const other = await family();
    expect(await withUser(db, other.maya, (tx) => vaultItemsMine(tx))).toEqual([]);
    // Not even the table is reachable directly.
    expect(
      await pgErrorOf(withUser(db, f.maya, (tx) => tx.execute(sql`select * from app.vault_items`))),
    ).toMatch(/permission denied/);
  });

  it("enforces single-use tokens, whose login it is, and Singpass-only Parents Gateway", async () => {
    const f = await family();
    const i = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, i));
    expect(await reason(withUser(db, f.maya, (tx) => vaultStoreItem(tx, { ...i })))).toBe(
      "token_used",
    );
    expect(
      await reason(withUser(db, f.maya, (tx) => vaultStoreItem(tx, item(f, { id: uuidv7() })))),
    ).toBe("duplicate");
    expect(
      await reason(
        withUser(db, f.maya, (tx) => vaultStoreItem(tx, item(f, { memberId: f.mayaMember }))),
      ),
    ).toBe("bad_member");
    expect(
      await reason(
        withUser(db, f.maya, (tx) =>
          vaultStoreItem(tx, item(f, { platform: "parents_gateway", envelope: null })),
        ),
      ),
    ).toBe("bad_member");
    expect(
      await reason(
        withUser(db, f.maya, (tx) =>
          vaultStoreItem(
            tx,
            item(f, {
              memberId: f.mayaMember,
              platform: "parents_gateway",
              origin: "https://pg.moe.edu.sg",
            }),
          ),
        ),
      ),
    ).toBe("bad_secret");
    expect(
      await withUser(db, f.maya, (tx) =>
        vaultStoreItem(
          tx,
          item(f, {
            memberId: f.mayaMember,
            platform: "parents_gateway",
            origin: "https://pg.moe.edu.sg",
            envelope: null,
            usernameHint: null,
            useBy: "me",
          }),
        ),
      ),
    ).toBe("added");
    // A child profile's login, and a household id that isn't the parent's.
    expect(
      await withUser(db, f.maya, (tx) => vaultStoreItem(tx, item(f, { memberId: f.mira }))),
    ).toBe("added");
    const other = await family();
    expect(await reason(withUser(db, other.maya, (tx) => vaultStoreItem(tx, item(f))))).toBe(
      "not_allowed",
    );
    // Replacing keeps the id (the envelope is bound to it) and clears a pending check.
    expect(
      await withUser(db, f.ravi, (tx) =>
        vaultStoreItem(tx, { ...i, nonce: uuidv7(), usernameHint: "ab•••" }),
      ),
    ).toBe("replaced");
  });

  it("keeps a login only its adder may use away from the other parent, activity included", async () => {
    const f = await family();
    const pg = item(f, {
      memberId: f.mayaMember,
      platform: "parents_gateway",
      origin: "https://pg.moe.edu.sg",
      envelope: null,
      useBy: "me",
    });
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, pg));
    expect(await withUser(db, f.ravi, (tx) => vaultItemsMine(tx))).toEqual([]);
    expect(await withUser(db, f.ravi, (tx) => vaultActivityMine(tx))).toEqual([]);
    expect(await withUser(db, f.ravi, (tx) => vaultRemoveItem(tx, pg.id))).toBe(false);
    expect(await withUser(db, f.ravi, (tx) => vaultSetUseBy(tx, pg.id, "parents"))).toBe(false);
    expect(await withUser(db, f.maya, (tx) => vaultSetUseBy(tx, pg.id, "parents"))).toBe(true);
    expect(await withUser(db, f.ravi, (tx) => vaultItemsMine(tx))).toHaveLength(1);
    const log = await withUser(db, f.maya, (tx) => vaultActivityMine(tx));
    expect(log.map((a) => a.action)).toEqual(["use_by_changed", "added"]);
    // Each row says which login it is about (the Vault drawer's history, Otie UI WP7).
    expect(log.map((a) => a.itemId)).toEqual([pg.id, pg.id]);
    expect(await withUser(db, f.ravi, (tx) => vaultRemoveItem(tx, pg.id))).toBe(true);
    expect(await withUser(db, f.maya, (tx) => vaultItemsMine(tx))).toEqual([]);
    expect((await withUser(db, f.maya, (tx) => vaultActivityMine(tx)))[0]).toMatchObject({
      action: "removed",
      actorIsMe: false,
      actorName: "Ravi",
      itemId: pg.id,
    });
  });

  it("gives the model names only", async () => {
    const f = await family();
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, item(f)));
    const logins = await withUser(db, f.maya, (tx) => vaultLoginsForModel(tx));
    expect(logins).toEqual([
      {
        memberName: "Aarav",
        platform: "mims",
        label: "MIMS",
        needsCheck: false,
        lastReadOkAt: null,
      },
    ]);
    expect(JSON.stringify(logins)).not.toContain("aa•••");
    expect(await withUser(db, f.maya, (tx) => vaultReadTarget(tx, " aarav ", "mims"))).toHaveLength(
      1,
    );
    expect(await withUser(db, f.maya, (tx) => vaultReadTarget(tx, "Mira", "mims"))).toEqual([]);
  });
});

describe("pause and fills", () => {
  it("fails closed while paused, on another origin, without a live task", async () => {
    const f = await family();
    const i = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, i));
    const { taskId, claimed } = await startTask(f, i.id);
    expect(claimed).toMatchObject({
      itemId: i.id,
      origin: MIMS,
      memberName: "Aarav",
      requestedBy: f.maya,
    });
    const fill = (origin = MIMS, task = taskId) =>
      withSystem(db, (tx) => vaultFill(tx, { taskId: task, itemId: i.id, origin }));
    expect(await fill("https://evil.example.com")).toEqual({ ok: false, refusal: "origin" });
    expect(await fill(MIMS, uuidv7())).toEqual({ ok: false, refusal: "task" });
    expect(await fill()).toEqual({ ok: true, householdId: f.household, envelope: ENVELOPE });

    await withUser(db, f.ravi, (tx) => vaultSetPaused(tx, true));
    expect((await withUser(db, f.maya, (tx) => vaultStateMine(tx))).pausedAt).toBeInstanceOf(Date);
    expect(await fill()).toEqual({ ok: false, refusal: "paused" });
    expect(await reason(withUser(db, f.maya, (tx) => vaultRequestRead(tx, i.id, uuidv7())))).toBe(
      "paused",
    );
    await withUser(db, f.maya, (tx) => vaultSetPaused(tx, false));
    expect((await withUser(db, f.maya, (tx) => vaultStateMine(tx))).pausedAt).toBeNull();
    expect(await reason(withUser(db, f.aaravUser, (tx) => vaultSetPaused(tx, true)))).toBe(
      "not_allowed",
    );

    // A finished task can't fill any more.
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, { taskId, state: "failed", result: "error", items: [], message: null }),
    );
    expect(await fill()).toEqual({ ok: false, refusal: "task" });
    const log = await withUser(db, f.maya, (tx) => vaultActivityMine(tx));
    expect(log.filter((a) => a.action === "used").map((a) => a.result)).toEqual(["failed"]);
  });

  it("refuses a read the parent may not use, and one with no password", async () => {
    const f = await family();
    const pg = item(f, {
      memberId: f.mayaMember,
      platform: "parents_gateway",
      origin: "https://pg.moe.edu.sg",
      envelope: null,
      useBy: "me",
    });
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, pg));
    expect(await reason(withUser(db, f.ravi, (tx) => vaultRequestRead(tx, pg.id, uuidv7())))).toBe(
      "not_allowed",
    );
    expect(await reason(withUser(db, f.maya, (tx) => vaultRequestRead(tx, pg.id, uuidv7())))).toBe(
      "no_secret",
    );
  });
});

describe("login checks and the School page (Flow E1)", () => {
  it("asks the parent who saved the login, then stores the read", async () => {
    const f = await family();
    const i = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, i));
    const { taskId } = await startTask(f, i.id);
    // Asking again while it runs reuses the task.
    expect(await withUser(db, f.ravi, (tx) => vaultRequestRead(tx, i.id, uuidv7()))).toBe(taskId);
    const checkId = uuidv7();
    expect(
      await withSystem(db, (tx) =>
        openBrowserCheck(tx, {
          taskId,
          checkId,
          kind: "singpass",
          ttlSeconds: 600,
          message: { outboxId: uuidv7(), payload: { text: "SLS wants a Singpass check" } },
        }),
      ),
    ).toBe(checkId);
    const outbox = await withUser(db, f.maya, (tx) =>
      tx.execute(sql`select user_id, conversation_id from app.outbox_messages
                     where idempotency_key = ${`vault-check:${taskId}`}`),
    );
    expect(outbox.rows).toEqual([{ user_id: f.maya, conversation_id: f.chat }]);
    expect(await withUser(db, f.maya, (tx) => vaultCheckView(tx, checkId))).toMatchObject({
      kind: "singpass",
      state: "waiting",
      origin: MIMS,
      memberName: "Aarav",
      taskState: "waiting_check",
    });
    // Only Maya, who saved it, sees the check.
    expect(await withUser(db, f.ravi, (tx) => vaultCheckView(tx, checkId))).toBeNull();
    const state = await withUser(db, f.maya, (tx) => schoolPortalState(tx, f.aarav));
    expect(state).toEqual([expect.objectContaining({ needsCheck: true, openCheckId: checkId })]);
    // Ravi, the other parent: no link, but he's told who has it. Aarav, the child: neither.
    expect((await withUser(db, f.ravi, (tx) => schoolPortalState(tx, f.aarav)))[0]).toMatchObject({
      needsCheck: true,
      openCheckId: null,
      checkBy: "Maya",
    });
    expect(
      (await withUser(db, f.aaravUser, (tx) => schoolPortalState(tx, f.aarav)))[0],
    ).toMatchObject({ needsCheck: true, openCheckId: null, checkBy: null });
    // The Vault page says the same: the link only for Maya, "sent to Maya" for Ravi.
    expect((await withUser(db, f.maya, (tx) => vaultItemsMine(tx)))[0]).toMatchObject({
      openCheckId: checkId,
      checkBy: null,
    });
    expect((await withUser(db, f.ravi, (tx) => vaultItemsMine(tx)))[0]).toMatchObject({
      needsCheck: true,
      openCheckId: null,
      checkBy: "Maya",
    });

    expect(await withSystem(db, (tx) => browserCheckPassed(tx, taskId))).toBe(true);
    expect(await withSystem(db, (tx) => leaseBrowserTask(tx, taskId, 300, "local-browser-1"))).toBe(
      true,
    );
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId,
        state: "done",
        result: "ok",
        items: [
          {
            kind: "assignment",
            title: "Science worksheet",
            subject: "Science",
            dueAt: "2026-11-02T15:59:00.000Z",
            status: "late",
            grade: null,
            sourceLabel: "SLS",
            externalId: "sls:1",
          },
        ],
        message: { outboxId: uuidv7(), payload: { text: "Done." } },
      }),
    );
    expect(await withUser(db, f.maya, (tx) => browserTaskView(tx, taskId))).toMatchObject({
      state: "done",
      result: "ok",
      checkId,
    });
    expect(await withUser(db, f.maya, (tx) => vaultCheckView(tx, checkId))).toMatchObject({
      state: "done",
    });
    // The child sees their own page; a parent sees it; the other child doesn't.
    for (const who of [f.maya, f.aaravUser]) {
      const items = await withUser(db, who, (tx) => schoolPortalItemsFor(tx, f.aarav));
      expect(items).toEqual([
        expect.objectContaining({ title: "Science worksheet", status: "late", sourceLabel: "SLS" }),
      ]);
    }
    expect(await withUser(db, f.aaravUser, (tx) => schoolPortalItemsFor(tx, f.mira))).toEqual([]);
    expect((await withUser(db, f.maya, (tx) => schoolPortalState(tx, f.aarav)))[0]).toMatchObject({
      needsCheck: false,
    });
    await seed(adminUrl, [
      ["update app.browser_tasks set finished_at = '2000-01-01' where id = $1", [taskId]],
    ]);
    expect(await withSystem(db, (tx) => lostBrowserTasks(tx, 50))).toContainEqual({
      taskId,
      boxRef: "local-browser-1",
    });
  });

  it("keeps the last data and the check state when the check times out", async () => {
    const f = await family();
    const i = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, i));
    const first = await startTask(f, i.id);
    const read = {
      kind: "assignment" as const,
      title: "English essay",
      subject: null,
      dueAt: null,
      status: "due" as const,
      grade: null,
      sourceLabel: "SLS",
      externalId: "sls:2",
    };
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId: first.taskId,
        state: "done",
        result: "ok",
        items: [read],
        message: null,
      }),
    );
    const second = await startTask(f, i.id);
    await withSystem(db, (tx) =>
      openBrowserCheck(tx, {
        taskId: second.taskId,
        checkId: uuidv7(),
        kind: "singpass",
        ttlSeconds: 600,
        message: { outboxId: uuidv7(), payload: { text: "check" } },
      }),
    );
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId: second.taskId,
        state: "needs_check",
        result: "check_timeout",
        items: [],
        message: null,
      }),
    );
    expect(await withUser(db, f.maya, (tx) => schoolPortalItemsFor(tx, f.aarav))).toEqual([
      expect.objectContaining({ title: "English essay" }),
    ]);
    expect((await withUser(db, f.maya, (tx) => schoolPortalState(tx, f.aarav)))[0]).toMatchObject({
      needsCheck: true,
      openCheckId: null,
    });
    const used = (await withUser(db, f.maya, (tx) => vaultActivityMine(tx))).filter(
      (a) => a.action === "used",
    );
    expect(used.map((a) => a.result)).toEqual([]); // no fill happened in this test
  });

  it("fails a task whose lease ran out", async () => {
    const f = await family();
    const i = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, i));
    const { taskId } = await startTask(f, i.id);
    await withSystem(db, (tx) => leaseBrowserTask(tx, taskId, 300, "local-browser-2"));
    await seed(adminUrl, [
      [
        "update app.browser_tasks set lease_until = now() - interval '1 second' where id = $1",
        [taskId],
      ],
    ]);
    await withSystem(db, (tx) => lostBrowserTasks(tx, 10));
    expect(await withUser(db, f.maya, (tx) => browserTaskView(tx, taskId))).toMatchObject({
      state: "failed",
      result: "lost",
    });
    expect(await withSystem(db, (tx) => leaseBrowserTask(tx, taskId, 300))).toBe(false);
  });
});

describe("Vault when people leave, and closed families (ADR-0021, ADR-0025)", () => {
  it("removing or leaving never trips on a saved login, and leaves no unusable one behind", async () => {
    const f = await family();
    const miraLogin = item(f, { memberId: f.mira });
    const raviOnly = item(f, { useBy: "me" });
    const shared = item(f, {
      platform: "other",
      origin: "https://portal.school.example",
      label: "Portal",
    });
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, miraLogin));
    await withUser(db, f.ravi, (tx) => vaultStoreItem(tx, raviOnly));
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, shared));

    // A child profile goes, and its login with it.
    expect((await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, f.mira))).ok).toBe(true);
    // The co-admin leaves: their "only me" login is deleted; the one for both parents stays.
    expect((await withUser(db, f.ravi, (tx) => leaveMyFamily(tx, null))).outcome).toBe("left");
    const left = await withUser(db, f.maya, (tx) => vaultItemsMine(tx));
    expect(left.map((i) => i.id)).toEqual([shared.id]);
    // Gone from the table, not just hidden.
    const admin = new pgClient.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      const r = await admin.query<{ id: string }>(
        "select id from app.vault_items where household_id = $1",
        [f.household],
      );
      expect(r.rows.map((x) => x.id)).toEqual([shared.id]);
    } finally {
      await admin.end();
    }
    // The child with an account goes; then the admin, alone, closes the family.
    expect((await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, f.aarav))).ok).toBe(true);
    expect((await withUser(db, f.maya, (tx) => leaveMyFamily(tx, null))).outcome).toBe("closed");
  });

  it("E1: a saver with no chat yet means the parent who asked gets the check", async () => {
    const f = await family();
    const login = item(f);
    await withUser(db, f.ravi, (tx) => vaultStoreItem(tx, login));
    const { taskId } = await startTask(f, login.id);
    const checkId = uuidv7();
    await withSystem(db, (tx) =>
      openBrowserCheck(tx, {
        taskId,
        checkId,
        kind: "singpass",
        ttlSeconds: 600,
        message: { outboxId: uuidv7(), payload: { text: "check" } },
      }),
    );
    expect(await withUser(db, f.maya, (tx) => vaultCheckView(tx, checkId))).toMatchObject({
      id: checkId,
      state: "waiting",
    });
    // The saver sees it too, on their Vault page and the check page (ADR-0025).
    expect(await withUser(db, f.ravi, (tx) => vaultCheckView(tx, checkId))).toMatchObject({
      id: checkId,
    });
    const [mine] = await withUser(db, f.ravi, (tx) => vaultItemsMine(tx));
    expect(mine).toMatchObject({
      id: login.id,
      needsCheck: true,
      openCheckId: checkId,
      checkBy: "Maya",
    });
    // Every link the Vault page gives opens the check page for that parent (never "isn't
    // yours"); Maya, who it was sent to, gets the link and no "sent to".
    for (const user of [f.maya, f.ravi]) {
      const [row] = await withUser(db, user, (tx) => vaultItemsMine(tx));
      expect(row?.openCheckId).toBe(checkId);
      expect(await withUser(db, user, (tx) => vaultCheckView(tx, checkId))).toMatchObject({
        id: checkId,
      });
    }
    expect((await withUser(db, f.maya, (tx) => vaultItemsMine(tx)))[0]?.checkBy).toBeNull();
    // Aarav (a child) never does.
    expect(await withUser(db, f.aaravUser, (tx) => vaultCheckView(tx, checkId))).toBeNull();
  });

  it("signs in once after saving: a verify read, shown on the Vault page", async () => {
    const f = await family();
    const login = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, login));
    const taskId = await withUser(db, f.maya, (tx) => vaultVerifyItem(tx, login.id, uuidv7()));
    expect(taskId).not.toBeNull();
    // Only one read of a login at a time.
    expect(await withUser(db, f.maya, (tx) => vaultVerifyItem(tx, login.id, uuidv7()))).toBeNull();
    let [row] = await withUser(db, f.maya, (tx) => vaultItemsMine(tx));
    expect(row?.verifyState).toBe("checking");
    const claimed = await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
    expect(claimed.find((c) => c.taskId === taskId)?.purpose).toBe("verify");
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId: taskId ?? "",
        state: "failed",
        result: "login_failed",
        items: [],
        message: null,
      }),
    );
    [row] = await withUser(db, f.maya, (tx) => vaultItemsMine(tx));
    expect(row?.verifyState).toBe("login_failed");
    // A sign-in check that works reads nothing: the last snapshot and its time stay.
    const read = await withUser(db, f.maya, (tx) => vaultRequestRead(tx, login.id, uuidv7()));
    await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
    const portalItem = {
      kind: "assignment" as const,
      title: "Science worksheet",
      subject: null,
      dueAt: null,
      status: "due" as const,
      grade: null,
      sourceLabel: "SLS",
      externalId: "a-1",
    };
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId: read,
        state: "done",
        result: "ok",
        items: [portalItem],
        message: null,
      }),
    );
    const [{ lastReadOkAt } = { lastReadOkAt: null }] = await withUser(db, f.maya, (tx) =>
      vaultItemsMine(tx),
    );
    const again = await withUser(db, f.maya, (tx) => vaultVerifyItem(tx, login.id, uuidv7()));
    await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId: again ?? "",
        state: "done",
        result: "ok",
        items: [],
        message: null,
      }),
    );
    [row] = await withUser(db, f.maya, (tx) => vaultItemsMine(tx));
    expect(row).toMatchObject({ verifyState: "ok", lastReadOkAt });
    expect(await withUser(db, f.maya, (tx) => schoolPortalItemsFor(tx, f.aarav))).toEqual([
      expect.objectContaining({ title: "Science worksheet" }),
    ]);
    // Paused: no check.
    await withUser(db, f.maya, (tx) => vaultSetPaused(tx, true));
    expect(await withUser(db, f.maya, (tx) => vaultVerifyItem(tx, login.id, uuidv7()))).toBeNull();
  });

  it("keeps the activity log when a login goes with its child profile (an audit record)", async () => {
    const f = await family();
    const login = item(f, { memberId: f.mira, label: "MIMS" });
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, login));
    const { taskId } = await startTask(f, login.id);
    await withSystem(db, (tx) => vaultFill(tx, { taskId, itemId: login.id, origin: MIMS }));
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, { taskId, state: "done", result: "ok", items: [], message: null }),
    );
    expect((await withUser(db, f.maya, (tx) => removeHouseholdMember(tx, f.mira))).ok).toBe(true);
    const log = await withUser(db, f.maya, (tx) => vaultActivityMine(tx));
    expect(log.map((a) => [a.action, a.result, a.itemLabel])).toEqual([
      ["removed", "ok", "MIMS"],
      ["used", "ok", "MIMS"],
      ["added", "ok", "MIMS"],
    ]);
    // The removal has no actor, and Mira's name is gone with her profile.
    expect(log[0]).toMatchObject({ actorIsMe: false, actorName: null, memberName: null });
    // "Remove" logs once, not twice.
    const other = item(f, {
      platform: "other",
      origin: "https://portal.school.example",
      label: "Portal",
    });
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, other));
    await withUser(db, f.maya, (tx) => vaultRemoveItem(tx, other.id));
    const after = await withUser(db, f.maya, (tx) => vaultActivityMine(tx));
    expect(after.filter((a) => a.itemLabel === "Portal").map((a) => a.action)).toEqual([
      "removed",
      "added",
    ]);
  });

  it("a closed family's reads are refused and never started", async () => {
    const f = await family();
    const login = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, login));
    const taskId = await withUser(db, f.maya, (tx) => vaultRequestRead(tx, login.id, uuidv7()));
    await seed(adminUrl, [
      ["update app.households set closed_at = now() where id = $1", [f.household]],
    ]);
    const claimed = await withSystem(db, (tx) => claimBrowserTasks(tx, 20, 300));
    expect(claimed.some((c) => c.taskId === taskId)).toBe(false);
    expect(await withUser(db, f.maya, (tx) => browserTaskView(tx, taskId))).toMatchObject({
      state: "failed",
      result: "closed",
    });
    expect(
      await reason(withUser(db, f.maya, (tx) => vaultRequestRead(tx, login.id, uuidv7()))),
    ).toBe("closed");
  });

  it("ends a read nobody started within 15 minutes, so the next request starts a new one", async () => {
    const f = await family();
    const login = item(f);
    await withUser(db, f.maya, (tx) => vaultStoreItem(tx, login));
    const first = await withUser(db, f.maya, (tx) => vaultRequestRead(tx, login.id, uuidv7()));
    await seed(adminUrl, [
      [
        "update app.browser_tasks set created_at = now() - interval '16 minutes' where id = $1",
        [first],
      ],
    ]);
    const second = await withUser(db, f.maya, (tx) => vaultRequestRead(tx, login.id, uuidv7()));
    expect(second).not.toBe(first);
    expect(await withUser(db, f.maya, (tx) => browserTaskView(tx, first))).toMatchObject({
      state: "failed",
      result: "not_started",
    });
  });
});
