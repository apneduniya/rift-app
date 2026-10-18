import { uuidv7 } from "@rift/core";
import {
  claimBrowserTasks,
  createDatabase,
  finishBrowserTask,
  openBrowserCheck,
  ensureMyHousehold,
  recordInbound,
  schema,
  vaultSetPaused,
  vaultStoreItem,
  withSystem,
  withUser,
} from "@rift/db";
import { HOLD_QUEUE_TIMEOUT_MS, holdTestQueue, seed, seedUser } from "@rift/db/testing";
import { type DecisionContext, decide, type Grant } from "@rift/policy";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { ToolContext, TriggerMessage } from "./context.js";
import { callTool, toolMap, V1_TOOLS } from "./index.js";
import { schoolPortalRead } from "./tools/vault.js";

/**
 * `vault.use` through the tools (ADR-0010, ADR-0017 as built): the first read of a child's portal
 * asks on a card that offers "Always for this site"; a code-checked "always" creates a grant for
 * exactly that login and origin; later reads run under it. The model never names a secret.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
// Queues and claims browser tasks: no other file of this package does so meanwhile.
let releaseQueue: (() => Promise<void>) | undefined;
beforeAll(async () => {
  releaseQueue = await holdTestQueue(adminUrl, "browser_tasks");
}, HOLD_QUEUE_TIMEOUT_MS);
afterAll(() => releaseQueue?.());
const tools = toolMap(V1_TOOLS);
const MIMS = "https://vle.learning.moe.edu.sg";
const ENVELOPE = '{"v":1,"k":"dev-local","w":"x","i":"y","c":"z","t":"t"}';

let maya = "";
let chat = "";
let household = "";
let aarav = "";
let itemId = "";

async function chatFor(userId: string, phone: string): Promise<string> {
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), userId, phone],
    ],
  ]);
  const rec = await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: phone,
      channelMessageId: `v-${phone}`,
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  return rec?.conversationId ?? "";
}

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya");
  household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  aarav = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Aarav')",
      [aarav, household],
    ],
  ]);
  chat = await chatFor(maya, "+99933330001");
  itemId = uuidv7();
  await withUser(db, maya, (tx) =>
    vaultStoreItem(tx, {
      id: itemId,
      nonce: uuidv7(),
      householdId: household,
      memberId: aarav,
      platform: "mims",
      origin: MIMS,
      label: "MIMS",
      usernameHint: "aa•••",
      envelope: ENVELOPE,
      useBy: "parents",
    }),
  );
});

function ctx(
  triggers: TriggerMessage[] = [],
  claims: Partial<ToolContext["claims"]> = {},
): ToolContext {
  return {
    db,
    claims: {
      userId: maya,
      turnId: uuidv7(),
      conversationId: chat,
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
      ...claims,
    },
    now: new Date(),
    timeZone: "Asia/Singapore",
    triggers,
    receipts: [],
    tools,
    portalUrl: "http://portal.test",
    browserWaitMs: 0,
    browserReads: true,
  };
}

const said = (text: string): TriggerMessage[] => [{ id: uuidv7(), text, fromUser: true }];

/** Asks to read Sofia's portal, from a tainted or a clean session. */
const askSofia = (tainted: boolean) =>
  callTool(
    tools,
    "school_portal_read",
    { child: "Sofia", platform: "mims" },
    ctx(said("how is sofia doing in sls?"), { tainted }),
  ) as Promise<{ ok: boolean; data: { needs_approval: boolean; approval_id: string } }>;

const read = {
  itemId: "",
  memberId: "",
  child: "Aarav",
  platform: "mims" as const,
  origin: MIMS,
  label: "MIMS",
};

function policyCtx(over: Partial<DecisionContext> = {}): DecisionContext {
  return {
    now: Date.now(),
    actor: { tier: "owner", verified: true },
    run: { kind: "interactive", chatId: "chat" },
    taint: { tainted: false, typedSlotsOnly: false },
    grants: [],
    ...over,
  };
}

const siteGrant = (account: string, site = MIMS): Grant => ({
  id: "g1",
  capability: "vault.use",
  kind: "site",
  account,
  target: { site },
  createdAt: Date.now(),
  expiresAt: Date.now() + 86_400_000,
  uses: 0,
  createdVia: "card",
  revoked: false,
});

describe("school_portal_read policy (vault.use)", () => {
  const args = { ...read, itemId: "0192f000-0000-7000-8000-000000000001" };
  const outcome = (c: DecisionContext) => decide(schoolPortalRead.policy, args, c);

  it("asks first and offers a site grant; a grant for this login and origin covers it", () => {
    expect(outcome(policyCtx())).toMatchObject({
      outcome: "ask",
      offer: expect.arrayContaining(["site"]),
    });
    // An outward action under a grant runs and is reported (auto_notify).
    expect(outcome(policyCtx({ grants: [siteGrant(args.itemId)] })).outcome).toMatch(/^auto/);
  });

  it("doesn't stretch a grant to another login, another origin, a tainted run or a routine", () => {
    expect(
      outcome(policyCtx({ grants: [siteGrant("0192f000-0000-7000-8000-00000000000f")] })).outcome,
    ).toBe("ask");
    expect(
      outcome(policyCtx({ grants: [siteGrant(args.itemId, "https://evil.example.com")] })).outcome,
    ).toBe("ask");
    expect(
      outcome(
        policyCtx({
          grants: [siteGrant(args.itemId)],
          taint: { tainted: true, typedSlotsOnly: false },
        }),
      ).outcome,
    ).toBe("ask");
    expect(
      outcome(
        policyCtx({
          run: {
            kind: "automation",
            mode: "do_it",
            routineId: "r",
            routineVersion: 0,
            manifest: [],
            preview: false,
          },
        }),
      ).outcome,
    ).not.toBe("auto");
    expect(
      outcome(policyCtx({ actor: { tier: "household_adult", verified: true } })).outcome,
    ).not.toBe("auto");
  });
});

describe("school_portal_read through the toolhost", () => {
  it("asks on a card with 'Always for this site', and an 'always' grants exactly this login", async () => {
    const first = ctx(said("how is aarav doing in sls?"));
    const asked = await callTool(
      tools,
      "school_portal_read",
      { child: "aarav", platform: "mims" },
      first,
    );
    expect(asked).toMatchObject({ ok: true, data: { needs_approval: true } });
    const approvalId = (asked as { data: { approval_id: string } }).data.approval_id;
    const [card] = await withUser(db, maya, (tx) =>
      tx
        .select()
        .from(schema.outboxMessages)
        .where(eq(schema.outboxMessages.idempotencyKey, `approval:${approvalId}`)),
    );
    expect(card?.payload).toMatchObject({
      text: expect.stringContaining("Use Aarav's MIMS login to read SLS"),
      choices: [
        { id: "1", label: "Yes" },
        { id: "2", label: "No" },
        { id: "3", label: "Always for this site" },
      ],
    });
    expect(JSON.stringify(card?.payload)).not.toMatch(/aa•••/);

    // "ok" is neither a yes nor an always.
    const vague = await callTool(
      tools,
      "approval_answer",
      { approval_id: approvalId, answer: "always" },
      ctx(said("ok")),
    );
    expect(vague).toMatchObject({ ok: false });
    const done = await callTool(
      tools,
      "approval_answer",
      { approval_id: approvalId, answer: "always" },
      ctx(said("Always")),
    );
    expect(done).toMatchObject({ ok: true, data: { approved: true, done: { state: "reading" } } });
    const grants = await withUser(db, maya, (tx) =>
      tx
        .select()
        .from(schema.grants)
        .where(and(eq(schema.grants.userId, maya), eq(schema.grants.capability, "vault.use"))),
    );
    expect(grants).toEqual([
      expect.objectContaining({
        kind: "site",
        account: itemId,
        scope: { site: MIMS },
        createdVia: "card",
        sourceApprovalId: approvalId,
      }),
    ]);

    // The next read runs under the grant: no card, the active task is reused.
    const again = await callTool(
      tools,
      "school_portal_read",
      { child: "Aarav", platform: "mims" },
      ctx(said("and now?")),
    );
    expect(again).toMatchObject({ ok: true, data: { state: "reading" } });
    const [used] = await withUser(db, maya, (tx) =>
      tx.select().from(schema.grants).where(eq(schema.grants.id, grants[0]!.id)),
    );
    expect(used?.uses).toBe(1);

    // A tainted turn asks again, grant or not.
    const tainted = await callTool(
      tools,
      "school_portal_read",
      { child: "Aarav", platform: "mims" },
      ctx(said("read it"), { tainted: true }),
    );
    expect(tainted).toMatchObject({ ok: true, data: { needs_approval: true } });
  });

  it("refuses 'always' on a card that didn't offer it", async () => {
    const row = uuidv7();
    await withUser(db, maya, (tx) =>
      tx.insert(schema.approvalRequests).values({
        id: row,
        userId: maya,
        capability: "vault.use",
        tool: "school_portal_read",
        actionHash: "h",
        preview: { card: "c", input: {}, conversationId: chat },
        turnId: uuidv7(),
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
    );
    const r = await callTool(
      tools,
      "approval_answer",
      { approval_id: row, answer: "always" },
      ctx(said("always")),
    );
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no "always" option') });
  });

  it("offers no read where no browser worker runs (no card, no queued task)", async () => {
    const off = { ...ctx(), browserReads: false };
    expect(
      await callTool(tools, "school_portal_read", { child: "Aarav", platform: "mims" }, off),
    ).toMatchObject({ ok: false, error: expect.stringContaining("can't read school portals yet") });
  });

  it("says no login is saved (with the Vault link, never asking for a password), and refuses while paused", async () => {
    const missing = await callTool(
      tools,
      "school_portal_read",
      { child: "Mira", platform: "mims" },
      ctx(),
    );
    expect(missing).toMatchObject({
      ok: false,
      error: expect.stringContaining("http://portal.test/vault/add"),
    });
    await withUser(db, maya, (tx) => vaultSetPaused(tx, true));
    try {
      // The grant from the first test lets it run, so the pause is what stops it.
      const paused = await callTool(
        tools,
        "school_portal_read",
        { child: "Aarav", platform: "mims" },
        ctx(),
      );
      expect(paused).toMatchObject({ ok: false, error: expect.stringContaining("paused") });
    } finally {
      await withUser(db, maya, (tx) => vaultSetPaused(tx, false));
    }
  });

  it("finds a child's login by first name when the family has the full name", async () => {
    const sofia = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Sofia Tan')",
        [sofia, household],
      ],
    ]);
    await withUser(db, maya, (tx) =>
      vaultStoreItem(tx, {
        id: uuidv7(),
        nonce: uuidv7(),
        householdId: household,
        memberId: sofia,
        platform: "mims",
        origin: MIMS,
        label: "MIMS",
        usernameHint: "so•••",
        envelope: ENVELOPE,
        useBy: "parents",
      }),
    );
    const cards = async (id: string) =>
      (
        await withUser(db, maya, (tx) =>
          tx
            .select()
            .from(schema.outboxMessages)
            .where(like(schema.outboxMessages.idempotencyKey, `approval:${id}%`)),
        )
      ).map((o) => (o.payload as { choices: { label: string }[] }).choices.map((c) => c.label));

    // Tainted: a card with no "Always". Asked again in a later turn: the same card, shown again
    // (so that turn has a reply). From a clean session: a new card that offers "Always".
    const tainted = await askSofia(true);
    expect(tainted).toMatchObject({ ok: true, data: { needs_approval: true } });
    expect(await cards(tainted.data.approval_id)).toEqual([["Yes", "No"]]);
    const again = await askSofia(true);
    expect(again.data.approval_id).toBe(tainted.data.approval_id);
    expect(await cards(tainted.data.approval_id)).toEqual([
      ["Yes", "No"],
      ["Yes", "No"],
    ]);
    const clean = await askSofia(false);
    expect(clean.data.approval_id).not.toBe(tainted.data.approval_id);
    expect(await cards(clean.data.approval_id)).toEqual([["Yes", "No", "Always for this site"]]);
    await seed(adminUrl, [
      [
        "delete from app.approval_requests where user_id = $1 and turn_id is not null and preview::text like '%Sofia%'",
        [maya],
      ],
      ["delete from app.vault_items where member_id = $1", [sofia]],
      ["delete from app.household_members where id = $1", [sofia]],
    ]);
  });

  it("gives a child nothing, and the model names only", async () => {
    const kid = await seedUser(adminUrl, "Kid");
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'child')",
        [household, kid],
      ],
    ]);
    const kidChat = await chatFor(kid, "+99933330002");
    const asChild = ctx([], { userId: kid, conversationId: kidChat });
    expect(
      await callTool(tools, "school_portal_read", { child: "Aarav", platform: "mims" }, asChild),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("Only a parent"),
    });
    const logins = await callTool(tools, "vault_logins", {}, ctx());
    expect(logins).toMatchObject({
      ok: true,
      data: {
        logins: [{ whose: "Aarav", platform: "mims", label: "MIMS" }],
        add_link: "http://portal.test/vault/add",
      },
    });
    expect(JSON.stringify(logins)).not.toContain("aa•••");
  });

  it("school_summary shows the last portal read, marked as needing a login check", async () => {
    // Before any read: the login is saved, the page has nothing, and code says offer a read.
    // Never a hint to add a login that exists (live run 2, scenario 3).
    const before = await callTool(tools, "school_summary", { child: "Aarav" }, ctx());
    expect(before).toMatchObject({
      ok: true,
      data: {
        sources: { calendar_links: [], school_mail_items: 0, chat_items: 0 },
        portals: [{ label: "MIMS", login_saved: true, last_read: null, read: "offer" }],
        empty: expect.stringContaining("The portal login is saved."),
      },
    });
    expect(JSON.stringify(before)).not.toMatch(/vault\/add|add a login|add it/i);
    // Only this file's login: other test files queue reads on the same database.
    const task = (await withSystem(db, (tx) => claimBrowserTasks(tx, 50, 120))).find(
      (t) => t.itemId === itemId,
    );
    expect(task).toBeDefined();
    await withSystem(db, (tx) =>
      finishBrowserTask(tx, {
        taskId: task?.taskId ?? "",
        state: "done",
        result: "ok",
        items: [
          {
            kind: "assignment",
            title: "Science worksheet: Magnets",
            subject: "Science",
            dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
            status: "due",
            grade: null,
            sourceLabel: "SLS",
            externalId: "a-101",
          },
        ],
        message: null,
      }),
    );
    const fresh = await callTool(tools, "school_summary", { child: "Aarav" }, ctx());
    expect(fresh).toMatchObject({
      ok: true,
      data: {
        portals: [{ label: "MIMS", needs_login_check: false, read: "not_needed" }],
        due_this_week: [expect.objectContaining({ title: "Science worksheet: Magnets" })],
      },
    });
    expect(fresh).not.toMatchObject({ data: { empty: expect.anything() } });
    // A day and more later the read is old: offer one again. No browser worker: never offer.
    const later = { ...ctx(), now: new Date(Date.now() + 2 * 86_400_000) };
    expect(await callTool(tools, "school_summary", { child: "Aarav" }, later)).toMatchObject({
      data: { portals: [{ read: "offer" }] },
    });
    const noWorker = { ...ctx(), browserReads: false };
    expect(await callTool(tools, "school_summary", { child: "Aarav" }, noWorker)).toMatchObject({
      data: { portals: [{ read: "unavailable" }] },
    });
    // A later read stops at a login check nobody did: the last data stays, flagged.
    await callTool(tools, "school_portal_read", { child: "Aarav", platform: "mims" }, ctx());
    const next = (await withSystem(db, (tx) => claimBrowserTasks(tx, 50, 120))).find(
      (t) => t.itemId === itemId,
    );
    await withSystem(db, (tx) =>
      openBrowserCheck(tx, {
        taskId: next?.taskId ?? "",
        checkId: uuidv7(),
        kind: "singpass",
        ttlSeconds: 60,
        message: { outboxId: uuidv7(), payload: { text: "check" } },
      }),
    );
    const flagged = await callTool(tools, "school_summary", { child: "Aarav" }, ctx());
    expect(flagged).toMatchObject({
      ok: true,
      data: {
        portals: [{ label: "MIMS", needs_login_check: true, read: "needs_login_check" }],
        due_this_week: [expect.objectContaining({ title: "Science worksheet: Magnets" })],
      },
    });
    // Maya saved the login and asked: the check link went to her, and she's told so plainly
    // (live run 2: never "the parent who saved the login has a link" to that very parent).
    const again = await callTool(
      tools,
      "school_portal_read",
      { child: "Aarav", platform: "mims" },
      ctx(),
    );
    expect(again).toMatchObject({
      ok: true,
      data: {
        state: "needs_login_check",
        tell_user: expect.stringContaining("Otie has sent you the link in this chat"),
      },
    });
    expect(JSON.stringify(again)).not.toContain("saved the login");
  });
});
