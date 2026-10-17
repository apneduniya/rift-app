import { uuidv7 } from "@rift/core";
import {
  answerWeekHandover,
  createDatabase,
  dueHandoverSyncs,
  ensureMyHousehold,
  openWeekHandover,
  recordInbound,
  weekItems,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { AppAccount, AppResult, AppsClient, ToolContext, TriggerMessage } from "./context.js";
import {
  callTool,
  refreshFamilyWeek,
  signServiceToken,
  signTurnToken,
  syncHandover,
  toolMap,
  V1_TOOLS,
  verifyServiceToken,
} from "./index.js";
import type { AppCall } from "./test/fake-apps.js";

/**
 * Family Week end to end in the tool layer (ADR-0022): the refresh from fake calendars, the
 * model's summary, a handover asked on a card, answered by the other parent, and written through
 * to both calendars by the policy. Fictional people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

const MAYA_CAL = "maya@example.com";
const ARJUN_WORK = "arjun@work.example.org";
const ARJUN_HOME = "arjun@example.com";

let maya = "";
let arjun = "";
let household = "";
let mayaChat = "";
let arjunChat = "";
let arjunMember = "";

const now = new Date();
const day = (n: number, h: number, m = 0) => {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() + n);
  d.setUTCHours(h, m, 0, 0);
  return d.toISOString();
};

async function query(text: string, values: unknown[]) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as Array<Record<string, unknown>>;
  } finally {
    await c.end();
  }
}

/** Calendars per person: Maya's Google (family items), Arjun's Outlook (busy/free, failing later). */
function familyApps(state: { outlookDown?: boolean } = {}, calls: AppCall[] = []) {
  const accounts: Record<string, AppAccount[]> = {
    [maya]: [
      { label: MAYA_CAL, provider: "google", toolkit: "googlecalendar", sharing: "family_items" },
    ],
    [arjun]: [
      { label: ARJUN_WORK, provider: "microsoft", toolkit: "outlook", sharing: "busy_free" },
      { label: ARJUN_HOME, provider: "google", toolkit: "googlecalendar", sharing: "family_items" },
    ],
  };
  const apps: AppsClient & { calls: AppCall[] } = {
    calls,
    async accounts(userId, toolkits) {
      return (accounts[userId] ?? []).filter((a) => toolkits.includes(a.toolkit));
    },
    async execute(_userId, action, args, account): Promise<AppResult> {
      calls.push({ action, args, account });
      if (action === "GOOGLECALENDAR_EVENTS_LIST")
        return account === MAYA_CAL
          ? {
              ok: true,
              data: {
                items: [
                  {
                    id: "swim",
                    summary: "Swim pickup, Ethan",
                    start: { dateTime: day(2, 8) },
                    end: { dateTime: day(2, 8, 30) },
                  },
                  {
                    id: "call",
                    summary: "Teams call",
                    start: { dateTime: day(2, 7, 30) },
                    end: { dateTime: day(2, 9) },
                  },
                ],
              },
            }
          : { ok: true, data: { items: [] } };
      if (action === "OUTLOOK_GET_CALENDAR_VIEW")
        return state.outlookDown
          ? { ok: false, error: "503" }
          : {
              ok: true,
              data: {
                value: [
                  {
                    id: "board",
                    subject: "Board meeting with Acme",
                    start: { dateTime: day(3, 2).slice(0, 19), timeZone: "UTC" },
                    end: { dateTime: day(3, 3).slice(0, 19), timeZone: "UTC" },
                  },
                ],
              },
            };
      if (action === "GOOGLECALENDAR_CREATE_EVENT") return { ok: true, data: { id: "swim-arjun" } };
      if (action === "GOOGLECALENDAR_EVENTS_GET")
        return { ok: true, data: { id: "swim", summary: "Swim pickup, Ethan", attendees: [] } };
      if (action === "GOOGLECALENDAR_DELETE_EVENT") return { ok: true, data: {} };
      return { ok: false, error: `no fake for ${action}` };
    },
  };
  return apps;
}

async function chatFor(user: string, phone: string): Promise<string> {
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), user, phone],
    ],
  ]);
  const rec = await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: phone,
      channelMessageId: `w-${uuidv7()}`,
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
  maya = await seedUser(adminUrl, "Maya Chauhan");
  arjun = await seedUser(adminUrl, "Arjun Chauhan");
  household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  arjunMember = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
      [arjunMember, household, arjun],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [uuidv7(), household],
    ],
  ]);
  for (const [user, email, toolkit, sharing] of [
    [maya, MAYA_CAL, "googlecalendar", "family_items"],
    [arjun, ARJUN_WORK, "outlook", "busy_free"],
    [arjun, ARJUN_HOME, "googlecalendar", "family_items"],
  ] as const)
    await seed(adminUrl, [
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', $3, $4, $5, $3, $6, '{}')`,
        [uuidv7(), user, `ca_${uuidv7()}`, email, toolkit, sharing],
      ],
    ]);
  mayaChat = await chatFor(maya, "+99922230001");
  arjunChat = await chatFor(arjun, "+99922230002");
});

const said = (text: string): TriggerMessage => ({ id: uuidv7(), text, fromUser: true });

function ctx(
  user: string,
  conversationId: string,
  apps: AppsClient,
  triggers: TriggerMessage[] = [],
): ToolContext {
  return {
    db,
    claims: {
      userId: user,
      turnId: uuidv7(),
      conversationId,
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
    },
    now: new Date(),
    timeZone: "Asia/Singapore",
    triggers,
    receipts: [],
    apps,
    portalUrl: "https://app.otie.example.com",
  };
}

const read = (user: string) =>
  withUser(db, user, (tx) =>
    weekItems(tx, new Date(now.getTime() - 864e5), new Date(now.getTime() + 9 * 864e5)),
  );

describe("Family Week refresh and tools", () => {
  it("refreshes every member's calendars without a model, keeping a failed source's snapshot", async () => {
    const r = await refreshFamilyWeek(db, familyApps(), household, new Date());
    expect(r).toMatchObject({ accounts: 3, failed: 0 });
    let items = (await read(arjun)).filter((i) => !i.removedAt);
    expect(items.map((i) => i.title ?? "busy").toSorted()).toEqual([
      "Swim pickup, Ethan",
      "Teams call",
      "busy",
    ]);
    // Outlook down: the board meeting stays (busy), marked not updated.
    const again = await refreshFamilyWeek(
      db,
      familyApps({ outlookDown: true }),
      household,
      new Date(),
    );
    expect(again.failed).toBe(1);
    items = (await read(maya)).filter((i) => !i.removedAt);
    expect(items.find((i) => i.busy)).toMatchObject({ stale: true, title: null });
    const [page] = await query(
      "select refreshed_at is not null as done from app.live_pages where household_id = $1",
      [household],
    );
    expect(page).toEqual({ done: true });
  });

  it("summarises the week for the asking member, with the clash, who's free and the link", async () => {
    const r = await callTool(tools, "family_week_summary", {}, ctx(maya, mayaChat, familyApps()));
    expect(r.ok).toBe(true);
    const out = (r.ok ? r.data : {}) as {
      page: string;
      items: Array<{ title: string; owner: string; calendar: string }>;
      flags: Array<{ kind: string; who: string; free_to_take_it?: string[] }>;
    };
    expect(out.page).toBe("https://app.otie.example.com/p/week");
    expect(out.items.find((i) => i.title === "busy")).toMatchObject({
      owner: "Arjun",
      calendar: "Arjun's Outlook",
    });
    expect(JSON.stringify(out)).not.toContain("Acme");
    expect(out.flags).toEqual([
      expect.objectContaining({ kind: "pickup_gap", who: "Maya", free_to_take_it: ["Arjun"] }),
    ]);
    // Groups never see it.
    const group = ctx(maya, mayaChat, familyApps());
    group.claims = { ...group.claims, scope: { kind: "group", groupId: uuidv7() } };
    expect(await callTool(tools, "family_week_summary", {}, group)).toMatchObject({ ok: false });
  });

  it("hands a pickup over: card, the other parent's yes, then both calendars through the policy", async () => {
    const swim = (await read(maya)).find((i) => i.title === "Swim pickup, Ethan");
    if (!swim) throw new Error("no swim");
    const apps = familyApps();
    const first = await callTool(
      tools,
      "family_week_ask_handover",
      { item_id: swim.id, to: "arjun" },
      ctx(maya, mayaChat, apps),
    );
    expect(first, JSON.stringify(first)).toMatchObject({
      ok: true,
      data: { needs_approval: true },
    });
    const approval = first.ok ? (first.data as { approval_id: string }).approval_id : "";
    const yes = await callTool(
      tools,
      "approval_answer",
      { approval_id: approval, answer: "yes" },
      ctx(maya, mayaChat, apps, [said("yes")]),
    );
    expect(yes).toMatchObject({ ok: true, data: { approved: true, done: { asked: "Arjun" } } });
    const [ask] = await query(
      "select payload from app.outbox_messages where conversation_id = $1 and idempotency_key like 'week-handover:%'",
      [arjunChat],
    );
    expect((ask?.["payload"] as { text?: string } | undefined)?.text).toMatch(
      /^Maya asks: “Swim pickup, Ethan”, .+\. Can you take it\?$/,
    );

    // Arjun says "Take it" (the gateway's path).
    const open = await withSystem(db, (tx) => openWeekHandover(tx, arjun));
    expect(open?.title).toBe("Swim pickup, Ethan");
    await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId: arjun,
        handoverId: open?.id ?? "",
        yes: true,
        outboxId: uuidv7(),
        payload: { text: "Arjun took it" },
      }),
    );
    expect((await read(maya)).find((i) => i.id === swim.id)?.ownerMemberId).toBe(arjunMember);

    // The worker's job: added to Arjun's family calendar; removing it from Maya's always asks
    // her first (ADR-0010), so she gets a card in her own chat.
    const [due] = await withSystem(db, (tx) => dueHandoverSyncs(tx, 5));
    const outcome = await syncHandover(
      {
        db,
        apps,
        run: (claims, tool, args) =>
          callTool(tools, tool, args, {
            ...ctx(claims.userId, claims.conversationId, apps),
            claims,
          }),
      },
      due ?? "",
    );
    expect(outcome).toBe("moved");
    // A retry (or a second job) never adds it twice.
    const again = await syncHandover(
      {
        db,
        apps,
        run: (claims, tool, args) =>
          callTool(tools, tool, args, {
            ...ctx(claims.userId, claims.conversationId, apps),
            claims,
          }),
      },
      due ?? "",
    );
    expect(again).toBe("already_started");
    expect(apps.calls.map((c) => `${c.action} ${c.account}`)).toEqual([
      `GOOGLECALENDAR_CREATE_EVENT ${ARJUN_HOME}`,
      `GOOGLECALENDAR_EVENTS_GET ${MAYA_CAL}`,
    ]);
    const [card] = await query(
      "select payload from app.outbox_messages where conversation_id = $1 and idempotency_key like 'approval:%' order by created_at desc limit 1",
      [mayaChat],
    );
    expect((card?.["payload"] as { text?: string } | undefined)?.text).toMatch(
      /Remove “Swim pickup, Ethan”/,
    );

    // The next refresh: one item, on Arjun's calendar, still "was Maya's".
    const after = familyApps();
    after.execute = async (u, action, args, account) =>
      action === "GOOGLECALENDAR_EVENTS_LIST" && account === ARJUN_HOME
        ? {
            ok: true,
            data: {
              items: [
                {
                  id: "swim-arjun",
                  summary: "Swim pickup, Ethan",
                  start: { dateTime: day(2, 8) },
                  end: { dateTime: day(2, 8, 30) },
                },
              ],
            },
          }
        : familyApps().execute(u, action, args, account);
    await refreshFamilyWeek(db, after, household, new Date());
    const swims = (await read(maya)).filter(
      (i) => i.title === "Swim pickup, Ethan" && !i.removedAt,
    );
    expect(swims).toHaveLength(1);
    expect(swims[0]).toMatchObject({ id: swim.id, ownerMemberId: arjunMember });
    expect(swims[0]?.previousOwnerMemberId).not.toBeNull();
  });
});

describe("service tokens", () => {
  const key = "k".repeat(40);
  it("verify jobs, and refuse turn tokens", async () => {
    const job = { job: "week_refresh" as const, householdId: uuidv7() };
    expect(await verifyServiceToken(await signServiceToken(job, key), key)).toEqual(job);
    const turn = await signTurnToken(
      {
        userId: uuidv7(),
        turnId: uuidv7(),
        conversationId: uuidv7(),
        scope: { kind: "private" },
        tainted: false,
        run: { kind: "interactive" },
      },
      key,
    );
    await expect(verifyServiceToken(turn, key)).rejects.toThrow();
  });
});
