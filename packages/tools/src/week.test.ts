import { MEMBER_COLOUR_HEX, uuidv7 } from "@rift/core";
import {
  answerWeekHandover,
  createDatabase,
  dueHandoverSyncs,
  ensureMyHousehold,
  forgetAccountData,
  openWeekHandover,
  recordInbound,
  schema,
  weekItems,
  weekSources,
  withSystem,
  withUser,
} from "@rift/db";
import { claimRolledBack, seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { AppAccount, AppResult, AppsClient, ToolContext, TriggerMessage } from "./context.js";
import {
  approveByClick,
  callTool,
  JOB_TOOLS,
  nearestGoogleColour,
  OUTLOOK_PRESET,
  paintOwnerColours,
  refreshFamilyWeek,
  type RunTool,
  runCovered,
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
const RIYA_CAL = "riya@example.com";

let maya = "";
let arjun = "";
let riya = "";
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
/** Google's event colours as `colors.get` returns them (the classic palette). */
const PALETTE = {
  "1": { background: "#a4bdfc" },
  "2": { background: "#7ae7bf" },
  "3": { background: "#dbadff" },
  "4": { background: "#ff887c" },
  "5": { background: "#fbd75b" },
  "6": { background: "#ffb878" },
  "7": { background: "#46d6db" },
  "8": { background: "#e1e1e1" },
  "9": { background: "#5484ed" },
  "10": { background: "#51b749" },
  "11": { background: "#dc2127" },
};

function familyApps(
  state: { outlookDown?: boolean; guests?: Record<string, string[]> } = {},
  calls: AppCall[] = [],
) {
  const accounts: Record<string, AppAccount[]> = {
    [maya]: [
      { label: MAYA_CAL, provider: "google", toolkit: "googlecalendar", sharing: "family_items" },
    ],
    [arjun]: [
      { label: ARJUN_WORK, provider: "microsoft", toolkit: "outlook", sharing: "busy_free" },
      { label: ARJUN_HOME, provider: "google", toolkit: "googlecalendar", sharing: "family_items" },
    ],
    [riya]: [
      { label: RIYA_CAL, provider: "google", toolkit: "googlecalendar", sharing: "family_items" },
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
      if (action === "GOOGLECALENDAR_CREATE_EVENT") {
        const title = String((args as { summary?: unknown }).summary);
        const id = title.startsWith("Swim")
          ? account === MAYA_CAL
            ? "swim-maya"
            : "swim-arjun"
          : `copy-${title.toLowerCase().replace(/\W+/g, "-")}`;
        return { ok: true, data: { id } };
      }
      if (action === "GOOGLECALENDAR_EVENTS_GET") {
        const id = String((args as { event_id?: unknown }).event_id);
        return {
          ok: true,
          data: {
            id,
            summary: "Swim pickup, Ethan",
            attendees: (state.guests?.[id] ?? []).map((email) => ({ email })),
          },
        };
      }
      if (action === "GOOGLECALENDAR_DELETE_EVENT") return { ok: true, data: {} };
      if (action === "GOOGLECALENDAR_COLORS_GET") return { ok: true, data: { event: PALETTE } };
      if (action === "GOOGLECALENDAR_PATCH_EVENT") return { ok: true, data: { id: "patched" } };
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

/** The toolhost's job runner: a covered follow-up through `runCovered`, anything else as a call. */
const jobRun =
  (apps: AppsClient, set = tools): RunTool =>
  (claims, tool, args, covered) => {
    const c = { ...ctx(claims.userId, claims.conversationId, apps), claims };
    return covered ? runCovered(set, tool, args, c, covered) : callTool(set, tool, args, c);
  };

/** How many approval cards were queued in a chat. */
const approvalCards = async (conversationId: string) =>
  Number(
    (
      await query(
        "select count(*)::int as n from app.outbox_messages where conversation_id = $1 and idempotency_key like 'approval:%'",
        [conversationId],
      )
    )[0]?.["n"] ?? 0,
  );

describe("Family Week refresh and tools", () => {
  it("refreshes every member's calendars without a model, keeping a failed source's snapshot", async () => {
    const r = await refreshFamilyWeek(db, familyApps(), household, new Date());
    expect(r).toMatchObject({ accounts: 3, failed: 0 });
    let items = (await read(maya)).filter((i) => !i.removedAt);
    expect(items.map((i) => i.title ?? "busy").toSorted()).toEqual([
      "Swim pickup, Ethan",
      "Teams call",
      "busy",
    ]);
    // Arjun's work calendar is busy/free: he sees his own titles, the family sees "busy".
    items = (await read(arjun)).filter((i) => !i.removedAt);
    expect(items.map((i) => i.title ?? "busy").toSorted()).toEqual([
      "Board meeting with Acme",
      "Swim pickup, Ethan",
      "Teams call",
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

    // The worker's job: added to Arjun's family calendar, then removed from Maya's. It was on her
    // own calendar and her card said it would come off it, so her one yes covers the removal:
    // no second card (Adarsh, 2026-10-18).
    const cardsBefore = await approvalCards(mayaChat);
    const due = (await claimRolledBack(db, (tx) => dueHandoverSyncs(tx, 1000))).find(
      (id) => id === open?.id,
    );
    const outcome = await syncHandover({ db, apps, run: jobRun(apps) }, due ?? "");
    expect(outcome).toBe("moved");
    // A retry (or a second job) never adds it twice.
    const again = await syncHandover({ db, apps, run: jobRun(apps) }, due ?? "");
    expect(again).toBe("already_started");
    expect(apps.calls.map((c) => `${c.action} ${c.account}`)).toEqual([
      `GOOGLECALENDAR_CREATE_EVENT ${ARJUN_HOME}`,
      `GOOGLECALENDAR_EVENTS_GET ${MAYA_CAL}`,
      `GOOGLECALENDAR_DELETE_EVENT ${MAYA_CAL}`,
    ]);
    expect(apps.calls.at(-1)?.args).toMatchObject({ event_id: "swim", send_updates: "none" });
    expect(await approvalCards(mayaChat)).toBe(cardsBefore);
    // Recorded once, against her approval of the ask.
    const removed = await query(
      "select approval_id, status, tool from app.action_executions where idempotency_key = $1",
      [`covered:handover-remove:${due}`],
    );
    expect(removed).toEqual([
      { approval_id: approval, status: "succeeded", tool: "calendar_delete_event" },
    ]);

    // The same yes can't be used again: not for this removal, and not for any other event.
    const mayaCtx = { ...ctx(maya, mayaChat, apps), tools };
    const cover = {
      approvalId: approval,
      approvedTool: "family_week_ask_handover",
      key: `handover-remove:${due}`,
      expect: { event_id: "swim", account: MAYA_CAL },
    };
    const reuse = await runCovered(
      tools,
      "calendar_delete_event",
      { event_id: "swim", account: MAYA_CAL },
      mayaCtx,
      cover,
    );
    expect(reuse).toMatchObject({ ok: false, error: expect.stringMatching(/already done/) });
    const other = await runCovered(
      tools,
      "calendar_delete_event",
      { event_id: "call", account: MAYA_CAL },
      mayaCtx,
      { ...cover, key: "another" },
    );
    expect(other).toMatchObject({ ok: true, data: { needs_approval: true } });
    expect(apps.calls.filter((c) => c.action === "GOOGLECALENDAR_DELETE_EVENT")).toHaveLength(1);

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

  it("gives an item from the page: the click is the yes, the ask goes to his chat, the move needs no card", async () => {
    const call = (await read(maya)).find((i) => i.title === "Teams call");
    if (!call) throw new Error("no call");
    const apps = familyApps();
    const cards = await approvalCards(mayaChat);
    // "Give to Arjun" on Family Week: the member is named by id.
    const r = await approveByClick(
      tools,
      "family_week_ask_handover",
      { item_id: call.id, to: arjunMember },
      ctx(maya, mayaChat, apps),
    );
    expect(r).toMatchObject({ ok: true, data: { approved: true, done: { asked: "Arjun" } } });
    const [approval] = await query(
      "select id, state, decided_via from app.approval_requests where user_id = $1 and tool = 'family_week_ask_handover' order by created_at desc limit 1",
      [maya],
    );
    expect(approval).toMatchObject({ state: "executed", decided_via: "portal" });
    expect(await approvalCards(mayaChat)).toBe(cards); // no card for a click
    const open = await withSystem(db, (tx) => openWeekHandover(tx, arjun));
    expect(open).toMatchObject({ title: "Teams call", take: false });
    await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId: arjun,
        handoverId: open?.id ?? "",
        yes: true,
        outboxId: uuidv7(),
        payload: { text: "Arjun took it" },
      }),
    );
    const due = (await claimRolledBack(db, (tx) => dueHandoverSyncs(tx, 1000))).find(
      (id) => id === open?.id,
    );
    expect(await syncHandover({ db, apps, run: jobRun(apps) }, due ?? "")).toBe("moved");
    expect(apps.calls.map((c) => `${c.action} ${c.account}`)).toEqual([
      `GOOGLECALENDAR_CREATE_EVENT ${ARJUN_HOME}`,
      `GOOGLECALENDAR_EVENTS_GET ${MAYA_CAL}`,
      `GOOGLECALENDAR_DELETE_EVENT ${MAYA_CAL}`,
    ]);
    expect(await approvalCards(mayaChat)).toBe(cards);
    expect(
      await query("select approval_id from app.action_executions where idempotency_key = $1", [
        `covered:handover-remove:${due}`,
      ]),
    ).toEqual([{ approval_id: approval?.["id"] }]);
  });

  it("'I'll take it' asks the owner; their “Give it” is their one yes for the move off their calendar", async () => {
    const swim = (await read(maya)).find((i) => i.title === "Swim pickup, Ethan" && !i.removedAt);
    if (!swim) throw new Error("no swim");
    expect(swim.ownerMemberId).toBe(arjunMember);
    // It's on Arjun's own calendar now (the first handover moved it there).
    expect(swim.sourceMemberId).toBe(arjunMember);
    const apps = familyApps();
    const [me] = await query("select id from app.household_members where user_id = $1", [maya]);
    const mayaMember = String(me?.["id"]);
    const r = await approveByClick(
      tools,
      "family_week_ask_handover",
      { item_id: swim.id, to: mayaMember },
      ctx(maya, mayaChat, apps),
    );
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, data: { done: { asked: "Arjun" } } });
    const [ask] = await query(
      "select payload from app.outbox_messages where conversation_id = $1 and idempotency_key like 'week-handover:%' order by created_at desc limit 1",
      [arjunChat],
    );
    // The ask says it comes off his calendar, so his yes covers that.
    expect((ask?.["payload"] as { text?: string } | undefined)?.text).toMatch(
      /^Maya would like to take “Swim pickup, Ethan”, .+, from you\. If you say yes, it moves from your calendar to theirs\. Can they have it\?$/,
    );
    const open = await withSystem(db, (tx) => openWeekHandover(tx, arjun));
    expect(open).toMatchObject({ take: true, toName: "Maya Chauhan" });
    // Arjun says "Give it" (the gateway's path): recorded as his approval, answered in chat.
    await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId: arjun,
        handoverId: open?.id ?? "",
        yes: true,
        outboxId: uuidv7(),
        payload: { text: "Arjun gave it to you" },
      }),
    );
    const [given] = await query(
      `select a.id, a.user_id, a.tool, a.state, a.decided_via, a.preview->>'card' as card
       from app.week_handovers h join app.approval_requests a on a.id = h.answer_approval_id
       where h.id = $1`,
      [open?.id],
    );
    expect(given).toMatchObject({
      user_id: arjun,
      tool: "family_week_answer_handover",
      state: "executed",
      decided_via: "chat",
      card: "🔁 Give “Swim pickup, Ethan” to Maya? It moves to their calendar and comes off yours.",
    });

    const arjunCards = await approvalCards(arjunChat);
    const due = (await claimRolledBack(db, (tx) => dueHandoverSyncs(tx, 1000))).find(
      (id) => id === open?.id,
    );
    expect(await syncHandover({ db, apps, run: jobRun(apps) }, due ?? "")).toBe("moved");
    // Added to Maya's calendar, then removed from Arjun's with no second card.
    expect(apps.calls.map((c) => `${c.action} ${c.account}`)).toEqual([
      `GOOGLECALENDAR_CREATE_EVENT ${MAYA_CAL}`,
      `GOOGLECALENDAR_EVENTS_GET ${ARJUN_HOME}`,
      `GOOGLECALENDAR_DELETE_EVENT ${ARJUN_HOME}`,
    ]);
    expect(apps.calls.at(-1)?.args).toMatchObject({ event_id: "swim-arjun", send_updates: "none" });
    expect(await approvalCards(arjunChat)).toBe(arjunCards);
    // Recorded once, against his recorded answer.
    expect(
      await query(
        "select approval_id, user_id, status from app.action_executions where idempotency_key = $1",
        [`covered:handover-remove:${due}`],
      ),
    ).toEqual([{ approval_id: given?.["id"], user_id: arjun, status: "succeeded" }]);

    // His answer can't be used again: not for this removal, not for another event, not by Maya.
    const arjunCtx = { ...ctx(arjun, arjunChat, apps), tools };
    const cover = {
      approvalId: String(given?.["id"]),
      approvedTool: "family_week_answer_handover",
      key: `handover-remove:${due}`,
      expect: { event_id: "swim-arjun", account: ARJUN_HOME },
    };
    const reuse = await runCovered(
      tools,
      "calendar_delete_event",
      { event_id: "swim-arjun", account: ARJUN_HOME },
      arjunCtx,
      cover,
    );
    expect(reuse).toMatchObject({ ok: false, error: expect.stringMatching(/already done/) });
    const other = await runCovered(
      tools,
      "calendar_delete_event",
      { event_id: "another-event", account: ARJUN_HOME },
      arjunCtx,
      { ...cover, key: "another" },
    );
    expect(other).toMatchObject({ ok: true, data: { needs_approval: true } });
    const hers = await runCovered(
      tools,
      "calendar_delete_event",
      { event_id: "swim", account: MAYA_CAL },
      { ...ctx(maya, mayaChat, apps), tools },
      { ...cover, key: "hers", expect: { event_id: "swim", account: MAYA_CAL } },
    );
    expect(hers).toMatchObject({ ok: true, data: { needs_approval: true } });
    expect(apps.calls.filter((c) => c.action === "GOOGLECALENDAR_DELETE_EVENT")).toHaveLength(1);
  });

  it("puts owner colours on the calendars once, as each calendar's owner, never on events with guests", async () => {
    await seed(adminUrl, [
      ["update app.household_members set colour = 'coral' where user_id = $1", [maya]],
    ]);
    const apps = familyApps({ guests: { "copy-teams-call": ["client@example.org"] } });
    const set = toolMap([...V1_TOOLS, ...JOB_TOOLS]);
    const painted = await paintOwnerColours(db, jobRun(apps, set), household, uuidv7());
    // The swim is Maya's again (on her calendar, coral → Flamingo); the Teams call is Arjun's, but
    // it has a guest on his calendar, so it's skipped and noted.
    expect(painted).toEqual({ coloured: 1, skipped: 1, failed: 0 });
    const patches = apps.calls.filter((c) => c.action === "GOOGLECALENDAR_PATCH_EVENT");
    expect(patches).toEqual([
      {
        action: "GOOGLECALENDAR_PATCH_EVENT",
        account: MAYA_CAL,
        args: {
          calendar_id: "primary",
          event_id: "swim-maya",
          color_id: "4",
          send_updates: "none",
        },
      },
    ]);
    expect(
      await query(
        "select external_id, calendar_colour, calendar_colour_note from app.week_items where household_id = $1 and calendar_colour is not null order by external_id",
        [household],
      ),
    ).toEqual([
      {
        external_id: "copy-teams-call",
        calendar_colour: "sky",
        calendar_colour_note: "has_guests",
      },
      { external_id: "swim-maya", calendar_colour: "coral", calendar_colour_note: null },
    ]);
    // Written once: the next refresh has nothing to do.
    expect(await paintOwnerColours(db, jobRun(apps, set), household, uuidv7())).toEqual({
      coloured: 0,
      skipped: 0,
      failed: 0,
    });
    // The colour tool isn't offered to the model.
    expect(tools.has("calendar_set_event_colour")).toBe(false);
  });

  it("'I'll take it' with guests on the owner's event by the move: their “Give it” doesn't cover it, a card does", async () => {
    const swim = (await read(maya)).find((i) => i.title === "Swim pickup, Ethan" && !i.removedAt);
    if (!swim) throw new Error("no swim");
    // Maya's again, on her own calendar; Arjun asks for it.
    expect(swim.sourceMemberId).toBe(swim.ownerMemberId);
    const apps = familyApps({ guests: { "swim-maya": ["coach@example.org"] } });
    const r = await approveByClick(
      tools,
      "family_week_ask_handover",
      { item_id: swim.id, to: arjunMember },
      ctx(arjun, arjunChat, apps),
    );
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, data: { done: { asked: "Maya" } } });
    const open = await withSystem(db, (tx) => openWeekHandover(tx, maya));
    expect(open).toMatchObject({ take: true });
    await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId: maya,
        handoverId: open?.id ?? "",
        yes: true,
        outboxId: uuidv7(),
        payload: { text: "Maya gave it to you" },
      }),
    );
    const mayaCards = await approvalCards(mayaChat);
    const due = (await claimRolledBack(db, (tx) => dueHandoverSyncs(tx, 1000))).find(
      (id) => id === open?.id,
    );
    expect(await syncHandover({ db, apps, run: jobRun(apps) }, due ?? "")).toBe("moved");
    // A coach is on it now: removing it would tell them, so Maya decides on a card.
    expect(apps.calls.map((c) => c.action)).not.toContain("GOOGLECALENDAR_DELETE_EVENT");
    expect(await approvalCards(mayaChat)).toBe(mayaCards + 1);
    expect(
      await query("select 1 from app.action_executions where idempotency_key = $1", [
        `covered:handover-remove:${due}`,
      ]),
    ).toEqual([]);
  });

  it("a parent handing over an event on someone else's calendar: that calendar's owner still gets a card", async () => {
    const swim = (await read(maya)).find((i) => i.title === "Swim pickup, Ethan" && !i.removedAt);
    if (!swim) throw new Error("no swim");
    // Arjun's, on his own calendar now.
    expect(swim).toMatchObject({ ownerMemberId: arjunMember, sourceMemberId: arjunMember });
    riya = await seedUser(adminUrl, "Riya Chauhan");
    const riyaMember = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'plum')",
        [riyaMember, household, riya],
      ],
    ]);
    const riyaChat = await chatFor(riya, "+99922230003");
    const apps = familyApps();
    // Maya runs the family, so she may give Arjun's item to Riya (her click is her yes).
    const r = await approveByClick(
      tools,
      "family_week_ask_handover",
      { item_id: swim.id, to: riyaMember },
      ctx(maya, mayaChat, apps),
    );
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, data: { done: { asked: "Riya" } } });
    const open = await withSystem(db, (tx) => openWeekHandover(tx, riya));
    expect(open).toMatchObject({ take: false });
    await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId: riya,
        handoverId: open?.id ?? "",
        yes: true,
        outboxId: uuidv7(),
        payload: { text: "Riya took it" },
      }),
    );
    // Neither Maya's yes nor Riya's covers removing it from Arjun's calendar.
    expect(
      await query(
        "select approval_id is not null as asked, answer_approval_id, remove_external_id from app.week_handovers where id = $1",
        [open?.id],
      ),
    ).toEqual([{ asked: true, answer_approval_id: null, remove_external_id: null }]);
    const arjunCards = await approvalCards(arjunChat);
    const due = (await claimRolledBack(db, (tx) => dueHandoverSyncs(tx, 1000))).find(
      (id) => id === open?.id,
    );
    expect(await syncHandover({ db, apps, run: jobRun(apps) }, due ?? "")).toBe("moved");
    expect(apps.calls.map((c) => `${c.action} ${c.account}`)).toEqual([
      `GOOGLECALENDAR_CREATE_EVENT ${RIYA_CAL}`,
      `GOOGLECALENDAR_EVENTS_GET ${ARJUN_HOME}`,
    ]);
    expect(await approvalCards(arjunChat)).toBe(arjunCards + 1);
    expect(riyaChat).not.toBe("");
  });

  it("uses one Outlook category per member, keeping the person's own categories", async () => {
    const calls: AppCall[] = [];
    const apps: AppsClient = {
      accounts: async () => [
        {
          label: "lee@example.org",
          provider: "microsoft",
          toolkit: "outlook",
          sharing: "family_items",
        },
      ],
      async execute(_u, action, args, account) {
        calls.push({ action, args, account });
        if (action === "OUTLOOK_GET_EVENT")
          return {
            ok: true,
            data: { id: "o1", subject: "Swim", attendees: [], categories: ["Red", "Otie · Maya"] },
          };
        if (action === "OUTLOOK_GET_MASTER_CATEGORIES")
          return {
            ok: true,
            data: { value: [{ id: "c1", displayName: "Red", color: "preset0" }] },
          };
        return { ok: true, data: {} };
      },
    };
    const set = toolMap(JOB_TOOLS);
    const r = await callTool(
      set,
      "calendar_set_event_colour",
      { event_id: "o1", account: "lee@example.org", colour: "sky", owner: "Arjun" },
      ctx(maya, mayaChat, apps),
    );
    expect(r).toMatchObject({ ok: true, data: { coloured: true, category: "Otie · Arjun" } });
    expect(calls.map((c) => c.action)).toEqual([
      "OUTLOOK_GET_EVENT",
      "OUTLOOK_GET_MASTER_CATEGORIES",
      "OUTLOOK_CREATE_MASTER_CATEGORY",
      "OUTLOOK_GET_EVENT",
      "OUTLOOK_UPDATE_CALENDAR_EVENT",
    ]);
    expect(calls[2]?.args).toEqual({
      user_id: "me",
      display_name: "Otie · Arjun",
      color: "preset7",
    });
    expect(calls[4]?.args).toEqual({
      user_id: "me",
      event_id: "o1",
      categories: ["Red", "Otie · Arjun"],
    });
  });
});

describe("owner colour mapping", () => {
  it("maps each member colour to a different Google event colour and Outlook preset", () => {
    const google = Object.fromEntries(
      Object.entries(MEMBER_COLOUR_HEX).map(([name, hex]) => [
        name,
        nearestGoogleColour(hex, PALETTE),
      ]),
    );
    expect(google).toEqual({
      cinnamon: "6", // Tangerine
      sage: "10", // Basil
      coral: "4", // Flamingo
      plum: "3", // Grape
      sky: "9", // Blueberry
      teal: "7", // Peacock
      gold: "5", // Banana
      rose: "11", // Tomato
    });
    expect(new Set(Object.values(OUTLOOK_PRESET)).size).toBe(8);
    expect(nearestGoogleColour("#777777", PALETTE)).toBe("8"); // a grey only matches Graphite
    expect(nearestGoogleColour("#2f6690", {})).toBeNull();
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

describe("Family Week refresh while an account is removed", () => {
  it("skips a calendar removed mid-read and stores the rest", async () => {
    const noor = await seedUser(adminUrl, "Noor Haddad");
    const home = await withUser(db, noor, (tx) => ensureMyHousehold(tx));
    const connect = async (email: string) => {
      const id = uuidv7();
      await seed(adminUrl, [
        [
          `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
           values ($1, $2, 'composio', $3, $4, 'googlecalendar', $3, 'family_items', '{}')`,
          [id, noor, `ca_${uuidv7()}`, email],
        ],
      ]);
      return id;
    };
    const kept = await connect("noor@example.com");
    const removed = await connect("noor@old.example.com");
    const accounts: AppAccount[] = [
      {
        id: kept,
        label: "noor@example.com",
        provider: "google",
        toolkit: "googlecalendar",
        sharing: "family_items",
      },
      {
        id: removed,
        label: "noor@old.example.com",
        provider: "google",
        toolkit: "googlecalendar",
        sharing: "family_items",
      },
    ];
    const apps: AppsClient = {
      accounts: async () => accounts,
      async execute(_userId, action, _args, account): Promise<AppResult> {
        if (action !== "GOOGLECALENDAR_EVENTS_LIST") return { ok: false, error: "no fake" };
        if (account === "noor@old.example.com")
          // The person removes this account while it is being read (flow E7, as the portal does).
          await withUser(db, noor, async (tx) => {
            await forgetAccountData(tx, "noor@old.example.com", [removed]);
            await tx
              .delete(schema.connectedAccounts)
              .where(eq(schema.connectedAccounts.id, removed));
          });
        const id = account === "noor@example.com" ? "dentist" : "old-gym";
        return {
          ok: true,
          data: {
            items: [
              { id, summary: id, start: { dateTime: day(2, 9) }, end: { dateTime: day(2, 10) } },
            ],
          },
        };
      },
    };
    const r = await refreshFamilyWeek(db, apps, home, new Date());
    expect(r).toMatchObject({
      accounts: 2,
      failed: 0,
      gone: [{ toolkit: "googlecalendar", connectionId: removed }],
    });
    const items = await withUser(db, noor, (tx) =>
      weekItems(tx, new Date(Date.now() - 864e5), new Date(Date.now() + 8 * 864e5)),
    );
    expect(items.map((i) => i.title)).toEqual(["dentist"]);
    expect((await withUser(db, noor, (tx) => weekSources(tx))).map((s) => s.account)).toEqual([
      "noor@example.com",
    ]);
  });
});

/** A Google event in two days at `h`:00 UTC, as the fake calendars below list it. */
const ev = (id: string, summary: string, h: number) => ({
  id,
  summary,
  start: { dateTime: day(2, h) },
  end: { dateTime: day(2, h, 30) },
});

// Live run 3, finding 1 (ADR-0022 amendment, Adarsh 2026-10-21): Daniel's only calendar shares
// busy/free. A pickup handed to him moves onto it and stays a family item, so he can hand it back.
describe("Family Week: a handed-over event stays a family item", () => {
  it("hands it to a busy/free calendar, shows it in full, and hands it back", async () => {
    const mei = await seedUser(adminUrl, "Mei Lim");
    const daniel = await seedUser(adminUrl, "Daniel Lim");
    const home = await withUser(db, mei, (tx) => ensureMyHousehold(tx));
    const danielMember = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
        [danielMember, home, daniel],
      ],
    ]);
    const MEI_CAL = "mei@example.com";
    const DANIEL_CAL = "daniel@example.com";
    for (const [user, email, sharing] of [
      [mei, MEI_CAL, "family_items"],
      [daniel, DANIEL_CAL, "busy_free"],
    ] as const)
      await seed(adminUrl, [
        [
          `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
           values ($1, $2, 'composio', $3, $4, 'googlecalendar', $3, $5, '{}')`,
          [uuidv7(), user, `ca_${uuidv7()}`, email, sharing],
        ],
      ]);
    const meiChat = await chatFor(mei, "+99922240001");
    const danielChat = await chatFor(daniel, "+99922240002");

    // Two calendars that really change: create adds, delete removes, list reads back.
    const cals: Record<string, ReturnType<typeof ev>[]> = {
      [MEI_CAL]: [ev("swim", "Aarav swim pickup", 8)],
      [DANIEL_CAL]: [ev("golf", "Golf with clients", 10)],
    };
    let made = 0;
    const accounts: Record<string, AppAccount[]> = {
      [mei]: [
        { label: MEI_CAL, provider: "google", toolkit: "googlecalendar", sharing: "family_items" },
      ],
      [daniel]: [
        { label: DANIEL_CAL, provider: "google", toolkit: "googlecalendar", sharing: "busy_free" },
      ],
    };
    const apps: AppsClient = {
      accounts: async (userId, toolkits) =>
        (accounts[userId] ?? []).filter((a) => toolkits.includes(a.toolkit)),
      async execute(_userId, action, args, account): Promise<AppResult> {
        const cal = cals[account ?? ""] ?? [];
        const a = args as { summary?: string; event_id?: string };
        if (action === "GOOGLECALENDAR_EVENTS_LIST") return { ok: true, data: { items: cal } };
        if (action === "GOOGLECALENDAR_CREATE_EVENT") {
          const id = `moved-${++made}`;
          cal.push(ev(id, String(a.summary), 8));
          return { ok: true, data: { id } };
        }
        if (action === "GOOGLECALENDAR_EVENTS_GET") {
          const found = cal.find((e) => e.id === a.event_id);
          return found
            ? { ok: true, data: { ...found, attendees: [] } }
            : { ok: false, error: "404" };
        }
        if (action === "GOOGLECALENDAR_DELETE_EVENT") {
          cals[account ?? ""] = cal.filter((e) => e.id !== a.event_id);
          return { ok: true, data: {} };
        }
        if (action === "GOOGLECALENDAR_COLORS_GET") return { ok: true, data: { event: PALETTE } };
        if (action === "GOOGLECALENDAR_PATCH_EVENT") return { ok: true, data: { id: "patched" } };
        return { ok: false, error: `no fake for ${action}` };
      },
    };
    const readAs = (user: string) =>
      withUser(db, user, (tx) =>
        weekItems(tx, new Date(now.getTime() - 864e5), new Date(now.getTime() + 9 * 864e5)),
      ).then((items) => items.filter((i) => !i.removedAt));

    /** `from` asks on a card, says yes; `answerer` takes it; the job moves it. */
    async function handOver(
      from: { user: string; chat: string },
      itemId: string,
      to: string,
      answerer: string,
    ) {
      const asked = await callTool(
        tools,
        "family_week_ask_handover",
        { item_id: itemId, to },
        ctx(from.user, from.chat, apps),
      );
      expect(asked, JSON.stringify(asked)).toMatchObject({
        ok: true,
        data: { needs_approval: true },
      });
      const approvalId = asked.ok ? (asked.data as { approval_id: string }).approval_id : "";
      expect(
        await callTool(
          tools,
          "approval_answer",
          { approval_id: approvalId, answer: "yes" },
          ctx(from.user, from.chat, apps, [said("yes")]),
        ),
      ).toMatchObject({ ok: true, data: { approved: true } });
      const open = await withSystem(db, (tx) => openWeekHandover(tx, answerer));
      expect(open?.title).toBe("Aarav swim pickup");
      await withSystem(db, (tx) =>
        answerWeekHandover(tx, {
          userId: answerer,
          handoverId: open?.id ?? "",
          yes: true,
          outboxId: uuidv7(),
          payload: {},
        }),
      );
      const cardsBefore = await approvalCards(from.chat);
      expect(await syncHandover({ db, apps, run: jobRun(apps) }, open?.id ?? "")).toBe("moved");
      // The asker's one yes covered removing it from their own calendar: no second card.
      expect(await approvalCards(from.chat)).toBe(cardsBefore);
      await refreshFamilyWeek(db, apps, home, new Date());
    }

    await refreshFamilyWeek(db, apps, home, new Date());
    const swim = (await readAs(mei)).find((i) => i.title === "Aarav swim pickup");
    if (!swim) throw new Error("no swim");

    // Mei gives it to Daniel: it moves onto his busy/free calendar.
    await handOver({ user: mei, chat: meiChat }, swim.id, "Daniel", daniel);
    expect(cals[MEI_CAL]?.map((e) => e.id)).toEqual([]);
    expect(cals[DANIEL_CAL]?.map((e) => e.id)).toEqual(["golf", "moved-1"]);
    const meiView = await readAs(mei);
    expect(meiView).toHaveLength(2);
    // The family sees it in full; his golf stays a busy block.
    expect(meiView.find((i) => i.id === swim.id)).toMatchObject({
      title: "Aarav swim pickup",
      busy: false,
      shared: true,
      familyItem: true,
      ownerMemberId: danielMember,
    });
    expect(meiView.find((i) => i.id !== swim.id)).toMatchObject({ title: null, busy: true });
    const summary = await callTool(tools, "family_week_summary", {}, ctx(mei, meiChat, apps));
    expect(JSON.stringify(summary)).toContain("Aarav swim pickup");
    expect(JSON.stringify(summary)).not.toContain("Golf");

    // Daniel hands it back (refused in live run 3): it moves back to Mei's calendar.
    await handOver({ user: daniel, chat: danielChat }, swim.id, "Mei", mei);
    expect(cals[DANIEL_CAL]?.map((e) => e.id)).toEqual(["golf"]);
    expect(cals[MEI_CAL]?.map((e) => e.id)).toEqual(["moved-2"]);
    const back = await readAs(daniel);
    expect(back.filter((i) => i.title === "Aarav swim pickup")).toEqual([
      expect.objectContaining({
        id: swim.id,
        familyItem: true,
        sourceMemberId: expect.any(String),
      }),
    ]);
    expect(back.find((i) => i.id === swim.id)?.ownerMemberId).not.toBe(danielMember);
  });
});
