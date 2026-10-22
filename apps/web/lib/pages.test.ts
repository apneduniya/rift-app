import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  mySummarySettings,
  schema,
  setSummarySettings,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { listApprovals, localDay, recentActions, todayItems } from "./activity";
import {
  addAutomation,
  describeSchedule,
  editAutomation,
  listAutomations,
  removeAutomation,
  setAutomationOn,
} from "./automations";
import type { AppConnector } from "./composio";
import { listPlans, removeConnection, setPlanSharing } from "./connections";
import { getSettings, saveSettings } from "./settings";
import { formatWhen } from "./when";

/**
 * Home, Approvals, Connections, Automations and Settings data (MVP scope Part 6 C), under the
 * person's own RLS. Fictional people only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

async function person(name: string, timeZone = "Asia/Singapore"): Promise<string> {
  const id = await seedUser(adminUrl, name, timeZone);
  await seed(adminUrl, [["update app.users set status = 'active' where id = $1", [id]]]);
  await withUser(db, id, (tx) => ensureMyHousehold(tx));
  return id;
}

const NOW = new Date("2026-10-20T04:00:00Z"); // Tue 20 Oct, 12:00 in Singapore

describe("approvals and recent actions", () => {
  it("splits waiting cards from history, and shows unanswered old cards as expired", async () => {
    const maya = await person("Maya");
    const card = (state: "pending" | "executed", expiresAt: Date, text: string) =>
      withUser(db, maya, (tx) =>
        tx.insert(schema.approvalRequests).values({
          id: uuidv7(),
          userId: maya,
          capability: "email.send",
          tool: "mail_send",
          actionHash: text,
          preview: { card: text, input: {}, conversationId: uuidv7() },
          state: "pending",
          expiresAt,
        }),
      );
    await card(
      "pending",
      new Date(NOW.getTime() + 3_600_000),
      "✉️ Send from maya@example.com\nTo: coach@club.example.com",
    );
    await card("pending", new Date(NOW.getTime() - 1000), "✉️ Old one");
    const { pending, history } = await listApprovals(db, maya, NOW);
    expect(pending.map((a) => a.card)).toEqual([
      "✉️ Send from maya@example.com\nTo: coach@club.example.com",
    ]);
    expect(history.map((a) => [a.card, a.state])).toEqual([["✉️ Old one", "expired"]]);
    // Nobody else sees them.
    const arjun = await person("Arjun");
    expect(await listApprovals(db, arjun, NOW)).toEqual({ pending: [], history: [] });
  });

  it("offers Undo only within 24 hours, once, and never for sent mail", async () => {
    const maya = await person("Maya");
    const action = (extra: Partial<typeof schema.actionExecutions.$inferInsert>) =>
      withUser(db, maya, (tx) =>
        tx.insert(schema.actionExecutions).values({
          id: uuidv7(),
          userId: maya,
          idempotencyKey: uuidv7(),
          auto: true,
          capability: "calendar.write_own",
          tool: "calendar_add_event",
          actionHash: "h",
          status: "succeeded",
          ...extra,
        }),
      );
    await action({ summary: "Added “Swim”", undo: { tool: "calendar_delete_event", input: {} } });
    await action({ summary: "Added “Done”", undo: { tool: "x", input: {} }, undoneAt: new Date() });
    await action({ summary: "Email to coach@club.example.com", tool: "mail_send", undo: null });
    const list = await recentActions(db, maya, new Date());
    const by = (s: string) => list.find((a) => a.summary.includes(s));
    expect(by("Swim")).toMatchObject({ undoable: true, undone: false, sent: false });
    expect(by("Done")).toMatchObject({ undoable: false, undone: true });
    expect(by("Email")).toMatchObject({ undoable: false, sent: true });
    expect(
      (await recentActions(db, maya, new Date(Date.now() + 25 * 3_600_000))).some(
        (a) => a.undoable,
      ),
    ).toBe(false);
  });

  it("lists today's reminders in the person's own day", async () => {
    const maya = await person("Maya");
    const reminder = (dueAt: Date, text: string) =>
      withUser(db, maya, (tx) =>
        tx.insert(schema.reminders).values({
          id: uuidv7(),
          userId: maya,
          text,
          dueAt,
          timeZone: "Asia/Singapore",
        }),
      );
    await reminder(new Date("2026-10-20T08:00:00Z"), "Pack swim kit"); // 4pm SGT today
    await reminder(new Date("2026-10-20T17:00:00Z"), "Tomorrow 1am"); // 1am SGT Wed
    const items = await todayItems(db, maya, "Asia/Singapore", NOW);
    expect(items.map((i) => i.text)).toEqual(["Pack swim kit"]);
  });

  it("works out local days and short times across time zones", () => {
    expect(localDay(NOW, "Asia/Singapore")).toEqual({
      start: new Date("2026-10-19T16:00:00Z"),
      end: new Date("2026-10-20T16:00:00Z"),
    });
    // London on the day the clocks go back is 25 hours long.
    const day = localDay(new Date("2026-10-25T12:00:00Z"), "Europe/London");
    expect(day.end.getTime() - day.start.getTime()).toBe(25 * 3_600_000);
    expect(formatWhen(new Date("2026-10-20T07:05:00Z"), "Asia/Singapore", NOW)).toBe("3:05 pm");
    expect(formatWhen(new Date("2026-10-19T07:05:00Z"), "Asia/Singapore", NOW)).toBe(
      "Yesterday 3:05 pm",
    );
    expect(formatWhen(new Date("2026-10-16T07:05:00Z"), "Asia/Singapore", NOW)).toBe("Fri 16 Oct");
  });
});

describe("automations", () => {
  it("lists the daily summary from settings, adds a suggestion, edits, pauses and removes", async () => {
    const maya = await person("Maya");
    let { automations, suggestions } = await listAutomations(db, maya);
    expect(automations).toEqual([
      expect.objectContaining({ id: "daily-summary", on: true, at: "18:00", managed: true }),
    ]);
    expect(suggestions.map((s) => s.slug)).toEqual([
      "morning-brief",
      "family-week-ahead",
      "weekly-review",
      "school-mail-calendar",
      "bills-due",
      "trip-page",
      "homework-check",
    ]);

    expect(await addAutomation(db, maya, "family-week-ahead", NOW)).toBe(true);
    expect(await addAutomation(db, maya, "daily-summary", NOW)).toBe(false);
    expect(await addAutomation(db, maya, "custom", NOW)).toBe(false);
    ({ automations, suggestions } = await listAutomations(db, maya));
    const week = automations.find((a) => a.name === "Family week ahead");
    expect(week).toMatchObject({ on: true, day: "SU", schedule: "Sundays at 7:00 pm" });
    expect(suggestions.map((s) => s.slug)).not.toContain("family-week-ahead");

    const id = week?.id ?? "";
    expect(await editAutomation(db, maya, id, { at: "20:15", day: "SA" }, NOW)).toBe(true);
    const [row] = await withUser(db, maya, (tx) =>
      tx.select().from(schema.routines).where(eq(schema.routines.id, id)),
    );
    expect(row).toMatchObject({
      scheduleRrule: "FREQ=WEEKLY;BYDAY=SA",
      scheduleAt: "20:15",
      nextRunAt: new Date("2026-10-24T12:15:00Z"),
    });
    expect(await setAutomationOn(db, maya, id, false, NOW)).toBe(true);
    expect((await listAutomations(db, maya)).automations.find((a) => a.id === id)?.on).toBe(false);
    expect(await removeAutomation(db, maya, id)).toBe(true);
    expect((await listAutomations(db, maya)).automations.map((a) => a.id)).toEqual([
      "daily-summary",
    ]);

    // The summary's switch, time and "remove" are its settings.
    expect(await editAutomation(db, maya, "daily-summary", { at: "19:00", day: null }, NOW)).toBe(
      true,
    );
    expect(await removeAutomation(db, maya, "daily-summary")).toBe(true);
    expect(await withUser(db, maya, (tx) => mySummarySettings(tx, maya))).toMatchObject({
      summaryAt: "19:00",
      dailySummary: false,
    });
    await withUser(db, maya, (tx) =>
      setSummarySettings(tx, maya, { quietStart: "18:30", quietEnd: "07:00" }),
    );
    expect(await editAutomation(db, maya, "daily-summary", { at: "21:00", day: null }, NOW)).toBe(
      "quiet_hours",
    );
  });

  it("can't touch someone else's routine", async () => {
    const maya = await person("Maya");
    const arjun = await person("Arjun");
    await addAutomation(db, maya, "morning-brief", NOW);
    const id =
      (await listAutomations(db, maya)).automations.find((a) => a.name === "Morning brief")?.id ??
      "";
    expect(await setAutomationOn(db, arjun, id, false, NOW)).toBe(false);
    expect(await removeAutomation(db, arjun, id)).toBe(false);
    expect(await editAutomation(db, arjun, id, { at: "09:00", day: null }, NOW)).toBe(false);
  });

  it("describes schedules in plain words", () => {
    expect(describeSchedule("FREQ=DAILY", "07:30")).toBe("Every day at 7:30 am");
    expect(describeSchedule("FREQ=WEEKLY;BYDAY=FR", "18:00")).toBe("Fridays at 6:00 pm");
    expect(describeSchedule(null, "00:05")).toBe("Every day at 12:05 am");
  });
});

describe("settings", () => {
  const base = {
    style: "warm" as const,
    colour: "sky" as const,
    dailySummary: true,
    summaryAt: "18:00",
    summaryLevel: "full" as const,
    quietStart: null,
    quietEnd: null,
    emailBackup: false,
  };

  it("saves every choice, and refuses a style not offered, a taken colour and bad quiet hours", async () => {
    const maya = await person("Maya");
    expect(
      await saveSettings(db, maya, {
        ...base,
        summaryAt: "19:30",
        summaryLevel: "less",
        quietStart: "22:00",
        quietEnd: "07:00",
        emailBackup: true,
      }),
    ).toEqual({ ok: true });
    expect(await getSettings(db, maya)).toMatchObject({
      style: "warm",
      colour: "sky",
      summaryAt: "19:30",
      summaryLevel: "less",
      quietStart: "22:00",
      quietEnd: "07:00",
      emailBackup: true,
      styles: ["direct", "warm", "playful"],
    });
    // A parent can't pick the children's style.
    expect(await saveSettings(db, maya, { ...base, style: "study_buddy" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await saveSettings(db, maya, { ...base, quietStart: "22:00" })).toEqual({
      ok: false,
      error: "quiet_hours",
    });
    expect(
      await saveSettings(db, maya, {
        ...base,
        summaryAt: "23:00",
        quietStart: "22:00",
        quietEnd: "07:00",
      }),
    ).toEqual({ ok: false, error: "summary_in_quiet_hours" });
  });
});

describe("plans and removing an account", () => {
  it("lets only a parent share their own plan with the family", async () => {
    const maya = await person("Maya");
    const planId = uuidv7();
    await withUser(db, maya, (tx) =>
      tx.insert(schema.aiPlans).values({
        id: planId,
        ownerUserId: maya,
        provider: "claude",
        planType: "max",
        status: "connected",
      }),
    );
    expect(await listPlans(db, maya)).toEqual([
      {
        id: planId,
        provider: "claude",
        planType: "max",
        own: true,
        shared: false,
        limitedUntil: null,
      },
    ]);
    expect(await setPlanSharing(db, maya, planId, true)).toBe(true);
    expect((await listPlans(db, maya))[0]?.shared).toBe(true);
    // Someone else can't change it.
    const lee = await person("Lee");
    expect(await setPlanSharing(db, lee, planId, false)).toBe(false);
    expect(await setPlanSharing(db, maya, planId, false)).toBe(true);
  });

  it("confirms a removal in the person's chat", async () => {
    const maya = await seedUser(adminUrl, "Maya");
    const conversation = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.conversations (id, user_id, channel, shard, external_chat_id) values ($1, $2, 'whatsapp', 0, '+99944440001')",
        [conversation, maya],
      ],
    ]);
    await withUser(db, maya, (tx) =>
      tx.insert(schema.connectedAccounts).values({
        id: uuidv7(),
        userId: maya,
        provider: "composio",
        providerAccountId: "ca_rm",
        externalAccountId: "ca_rm",
        toolkit: "gmail",
        email: "maya@bank.example.com",
        scopes: [],
      }),
    );
    const connector: AppConnector = {
      start: async () => ({ kind: "connected", externalAccountId: "x" }),
      statuses: async () => new Map(),
      address: async () => null,
      remove: async () => undefined,
    };
    expect(await removeConnection(db, connector, maya, "maya@bank.example.com")).toEqual({
      removed: 1,
      failed: 0,
    });
    const queued = await withUser(db, maya, (tx) => tx.select().from(schema.outboxMessages));
    expect(queued.map((q) => (q.payload as { text: string }).text)).toEqual([
      "Removed maya@bank.example.com. I stopped reading it and deleted what I read from it.",
    ]);
  });
});
