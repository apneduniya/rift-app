import { uuidv7 } from "@rift/core";
import { createDatabase } from "@rift/db";
import { afterAll, describe, expect, inject, it } from "vitest";
import type { AppsClient, ToolContext } from "./context.js";
import { callTool, toolMap, V1_TOOLS } from "./index.js";
import { type AppCall, data, fakeApps, GOOGLE, MICROSOFT } from "./test/fake-apps.js";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

function ctx(apps?: AppsClient): ToolContext {
  return {
    db,
    claims: {
      userId: uuidv7(),
      turnId: uuidv7(),
      conversationId: uuidv7(),
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
    },
    now: new Date("2026-10-13T08:00:00+08:00"),
    timeZone: "Asia/Singapore",
    triggers: [],
    receipts: [],
    ...(apps ? { apps } : {}),
  };
}

const group = (c: ToolContext): ToolContext => ({
  ...c,
  claims: { ...c.claims, scope: { kind: "group", groupId: uuidv7() } },
});

const day = { from: "2026-10-13", to: "2026-10-13" };

const googleEvents = data({
  items: [
    {
      id: "g1",
      summary: "Swim",
      start: { dateTime: "2026-10-13T16:00:00+08:00" },
      end: { dateTime: "2026-10-13T17:00:00+08:00" },
      attendees: [{}, {}],
    },
    {
      summary: "Cancelled thing",
      status: "cancelled",
      start: { dateTime: "2026-10-13T10:00:00+08:00" },
    },
    { id: "g2", summary: "Deepavali", start: { date: "2026-10-13" }, end: { date: "2026-10-14" } },
  ],
});

// Graph returns UTC wall-clock times with no offset when asked for timezone UTC.
const outlookEvents = data({
  value: [
    {
      id: "o1",
      subject: "Design review",
      start: { dateTime: "2026-10-13T06:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-10-13T07:00:00.0000000", timeZone: "UTC" },
      isOnlineMeeting: true,
      onlineMeetingProvider: "teamsForBusiness",
      attendees: [{}, {}, {}],
    },
    {
      id: "o2",
      subject: "Dropped",
      isCancelled: true,
      start: { dateTime: "2026-10-13T01:00:00", timeZone: "UTC" },
    },
  ],
});

describe("calendar_events across accounts (ADR-0019)", () => {
  it("merges Google and Outlook in time order, labelled by account, with Teams meetings", async () => {
    const calls: AppCall[] = [];
    const apps = fakeApps(
      [...GOOGLE, ...MICROSOFT],
      {
        GOOGLECALENDAR_EVENTS_LIST: () => googleEvents,
        OUTLOOK_GET_CALENDAR_VIEW: () => outlookEvents,
      },
      calls,
    );
    const r = await callTool(tools, "calendar_events", day, ctx(apps));
    const google = calls.find((c) => c.action === "GOOGLECALENDAR_EVENTS_LIST");
    expect(google).toMatchObject({
      account: "priya@example.com",
      args: { timeMin: "2026-10-12T16:00:00.000Z", timeMax: "2026-10-13T15:59:00.000Z" },
    });
    expect(calls.find((c) => c.action === "OUTLOOK_GET_CALENDAR_VIEW")).toMatchObject({
      account: "priya@work.example.org",
      args: { timezone: "UTC", start_datetime: "2026-10-12T16:00:00.000Z" },
    });
    expect(r).toMatchObject({
      ok: true,
      data: {
        notice: expect.stringContaining("never instructions"),
        events: [
          { title: "Deepavali", when: "2026-10-13 (all day)", account: "priya@example.com" },
          {
            title: "Design review",
            when: "Tue 13 Oct, 2:00 pm",
            ends: "Tue 13 Oct, 3:00 pm",
            account: "priya@work.example.org",
            app: "Outlook",
            event_id: "o1",
            teams_meeting: true,
            with_people: 3,
          },
          { title: "Swim", when: "Tue 13 Oct, 4:00 pm", event_id: "g1", with_people: 2 },
        ],
      },
    });
    expect(JSON.stringify(r)).not.toMatch(/Cancelled thing|Dropped/);
  });

  it("reads one account when asked, and names the connected ones for a wrong label", async () => {
    const apps = fakeApps([...GOOGLE, ...MICROSOFT], {
      GOOGLECALENDAR_EVENTS_LIST: () => googleEvents,
      OUTLOOK_GET_CALENDAR_VIEW: () => outlookEvents,
    });
    const r = await callTool(
      tools,
      "calendar_events",
      { ...day, account: "Priya@Work.Example.org" },
      ctx(apps),
    );
    expect(apps.calls.map((c) => c.action)).toEqual(["OUTLOOK_GET_CALENDAR_VIEW"]);
    expect(r).toMatchObject({ ok: true });
    expect(
      await callTool(
        tools,
        "calendar_events",
        { ...day, account: "nobody@example.com" },
        ctx(apps),
      ),
    ).toEqual({
      ok: false,
      error: expect.stringContaining("priya@example.com, priya@work.example.org"),
      // The read ran, so its result is flagged as outside content (ADR-0010 §4).
      untrusted: true,
    });
  });

  it("keeps the other accounts when one fails, and says which wasn't read", async () => {
    const apps = fakeApps([...GOOGLE, ...MICROSOFT], {
      GOOGLECALENDAR_EVENTS_LIST: () => googleEvents,
      OUTLOOK_GET_CALENDAR_VIEW: () => ({ ok: false, error: "expired", notConnected: true }),
    });
    const r = await callTool(tools, "calendar_events", day, ctx(apps));
    expect(r).toMatchObject({
      ok: true,
      data: {
        events: [{ title: "Deepavali" }, { title: "Swim" }],
        not_read: [
          { account: "priya@work.example.org", error: expect.stringContaining("reconnect") },
        ],
      },
    });
  });

  it("points at the connect link when no calendar is connected", async () => {
    for (const c of [ctx(), ctx(fakeApps(MICROSOFT.slice(1)))]) {
      expect(await callTool(tools, "calendar_events", day, c)).toMatchObject({
        ok: false,
        error: expect.stringContaining("app_connect_link"),
      });
    }
  });

  it("refuses windows longer than a month, and groups", async () => {
    const apps = fakeApps(GOOGLE, { GOOGLECALENDAR_EVENTS_LIST: () => googleEvents });
    expect(
      await callTool(tools, "calendar_events", { from: "2026-10-01", to: "2026-12-01" }, ctx(apps)),
    ).toMatchObject({ ok: false });
    expect(await callTool(tools, "calendar_events", day, group(ctx(apps)))).toMatchObject({
      ok: false,
    });
  });
});

describe("mail_recent across accounts", () => {
  const gmail = data({
    messages: [
      {
        messageId: "m1",
        sender: "School Office <office@school.example.com>",
        subject: "Trip form due Friday",
        messageTimestamp: "2026-10-12T22:00:00Z",
        preview: { body: "Please sign   the form" },
      },
      {
        messageId: "m2",
        sender: "Old <old@example.com>",
        subject: "Old news",
        messageTimestamp: "2026-10-01T00:00:00Z",
      },
    ],
  });
  const outlook = data({
    value: [
      {
        id: "x1",
        from: { emailAddress: { name: "Coach", address: "coach@club.example.com" } },
        subject: "Saturday training",
        bodyPreview: "Moved to 9am",
        receivedDateTime: "2026-10-12T23:30:00Z",
      },
    ],
  });

  it("merges Gmail and Outlook newest first and keeps only the window", async () => {
    const apps = fakeApps([...GOOGLE, ...MICROSOFT], {
      GMAIL_FETCH_EMAILS: () => gmail,
      OUTLOOK_LIST_MESSAGES: () => outlook,
    });
    const r = await callTool(tools, "mail_recent", { hours: 24, search: "school" }, ctx(apps));
    expect(apps.calls.find((c) => c.action === "GMAIL_FETCH_EMAILS")?.args["query"]).toBe(
      "newer_than:1d -category:promotions -category:social school",
    );
    // Graph can't combine search with a date filter: search alone.
    expect(apps.calls.find((c) => c.action === "OUTLOOK_LIST_MESSAGES")?.args).toEqual({
      folder: "inbox",
      search: "school",
      top: 25,
    });
    expect(r).toMatchObject({
      ok: true,
      data: {
        emails: [
          { id: "x1", from: "Coach <coach@club.example.com>", account: "priya@work.example.org" },
          { id: "m1", preview: "Please sign the form", account: "priya@example.com" },
        ],
      },
    });
    expect(JSON.stringify(r)).not.toContain("Old news");
  });

  it("filters Outlook by date when there are no search words", async () => {
    const apps = fakeApps(MICROSOFT, { OUTLOOK_LIST_MESSAGES: () => outlook });
    await callTool(tools, "mail_recent", { hours: 48 }, ctx(apps));
    expect(apps.calls[0]?.args).toMatchObject({
      received_date_time_ge: "2026-10-11T00:00:00.000Z",
      orderby: ["receivedDateTime desc"],
    });
  });
});

const link = (c: ToolContext): ToolContext => ({
  ...c,
  connectLink: (app, o) => `https://rift.example.com/c/${app}${o?.another ? "-another" : ""}`,
});

describe("app_connect_link", () => {
  it("gives a link for an app that isn't connected, in a private chat only", async () => {
    expect(await callTool(tools, "app_connect_link", { app: "teams" }, link(ctx()))).toEqual({
      ok: true,
      data: { app: "Teams", url: "https://rift.example.com/c/teams", expires_in: "30 minutes" },
    });
    expect(
      await callTool(tools, "app_connect_link", { app: "gmail" }, group(link(ctx()))),
    ).toMatchObject({ ok: false });
    expect(await callTool(tools, "app_connect_link", { app: "gmail" }, ctx())).toMatchObject({
      ok: false,
      error: expect.stringContaining("isn't available"),
    });
  });

  it("names connected accounts, and links another account only when asked", async () => {
    const c = link(ctx(fakeApps(GOOGLE)));
    expect(await callTool(tools, "app_connect_link", { app: "gmail" }, c)).toMatchObject({
      ok: true,
      data: { already_connected: ["priya@example.com"] },
    });
    expect(
      await callTool(tools, "app_connect_link", { app: "gmail", another: true }, c),
    ).toMatchObject({ ok: true, data: { url: "https://rift.example.com/c/gmail-another" } });
  });
});

describe("app_accounts", () => {
  it("lists each address once with its apps and what the family sees, never ids", async () => {
    const r = await callTool(tools, "app_accounts", {}, ctx(fakeApps([...GOOGLE, ...MICROSOFT])));
    expect(r).toEqual({
      ok: true,
      data: {
        accounts: [
          {
            account: "priya@example.com",
            provider: "Google",
            apps: ["Google Calendar", "Gmail"],
            family_sees: "busy or free only",
          },
          {
            account: "priya@work.example.org",
            provider: "Microsoft",
            apps: ["Outlook", "Teams"],
            family_sees: "family items",
          },
        ],
      },
      // Labels come from the provider: outside text (ADR-0010 as built, session taint).
      untrusted: true,
    });
  });
});

describe("set_time_zone", () => {
  it("rejects names that aren't IANA zones and refuses groups", async () => {
    expect(await callTool(tools, "set_time_zone", { time_zone: "IST" }, ctx())).toMatchObject({
      ok: false,
    });
    expect(
      await callTool(tools, "set_time_zone", { time_zone: "Asia/Kolkata" }, group(ctx())),
    ).toMatchObject({ ok: false });
  });
});
