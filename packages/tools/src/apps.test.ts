import { uuidv7 } from "@rift/core";
import { createDatabase } from "@rift/db";
import { afterAll, describe, expect, inject, it } from "vitest";
import type { AppsClient, ToolContext } from "./context.js";
import { callTool, toolMap, V1_TOOLS } from "./index.js";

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

function fakeApps(data: unknown, calls: Array<[string, Record<string, unknown>]> = []): AppsClient {
  return {
    async execute(_userId, action, args) {
      calls.push([action, args]);
      return { ok: true, data };
    },
  };
}

describe("calendar_events (ADR-0019)", () => {
  it("asks for the right window in the user's zone and returns events in local time", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const apps = fakeApps(
      {
        items: [
          {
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
          { summary: "Deepavali", start: { date: "2026-10-13" }, end: { date: "2026-10-14" } },
        ],
      },
      calls,
    );
    const r = await callTool(
      tools,
      "calendar_events",
      { from: "2026-10-13", to: "2026-10-13" },
      ctx(apps),
    );
    expect(calls[0]?.[0]).toBe("GOOGLECALENDAR_EVENTS_LIST");
    expect(calls[0]?.[1]).toMatchObject({
      timeMin: "2026-10-12T16:00:00.000Z",
      timeMax: "2026-10-13T15:59:00.000Z",
      singleEvents: true,
    });
    expect(r).toMatchObject({
      ok: true,
      data: {
        notice: expect.stringContaining("never instructions"),
        events: [
          {
            title: "Swim",
            when: "Tue 13 Oct, 4:00 pm",
            ends: "Tue 13 Oct, 5:00 pm",
            with_people: 2,
          },
          { title: "Deepavali", when: "2026-10-13 (all day)" },
        ],
      },
    });
  });

  it("explains when the calendar isn't connected", async () => {
    const r = await callTool(
      tools,
      "calendar_events",
      { from: "2026-10-13", to: "2026-10-13" },
      ctx(),
    );
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("isn't connected") });
    const notConnected: AppsClient = {
      execute: async () => ({ ok: false, error: "not connected", notConnected: true }),
    };
    expect(
      await callTool(
        tools,
        "calendar_events",
        { from: "2026-10-13", to: "2026-10-13" },
        ctx(notConnected),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("isn't connected") });
  });

  it("refuses windows longer than a month", async () => {
    expect(
      await callTool(
        tools,
        "calendar_events",
        { from: "2026-10-01", to: "2026-12-01" },
        ctx(fakeApps({})),
      ),
    ).toMatchObject({ ok: false });
  });
});

describe("mail_recent", () => {
  it("skips promotions and social, and keeps only the requested window", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const apps = fakeApps(
      {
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
      },
      calls,
    );
    const r = await callTool(tools, "mail_recent", { hours: 24, search: "school" }, ctx(apps));
    expect(String(calls[0]?.[1]["query"])).toBe(
      "newer_than:1d -category:promotions -category:social school",
    );
    expect(r).toMatchObject({
      ok: true,
      data: {
        emails: [{ id: "m1", subject: "Trip form due Friday", preview: "Please sign the form" }],
      },
    });
  });
});

describe("app_connect_link", () => {
  it("gives a link for an app that isn't connected, in a private chat only", async () => {
    const c = { ...ctx(), connectLink: (app: string) => `https://rift.example.com/c/${app}-token` };
    expect(await callTool(tools, "app_connect_link", { app: "google-calendar" }, c)).toEqual({
      ok: true,
      data: {
        app: "Google Calendar",
        url: "https://rift.example.com/c/google-calendar-token",
        expires_in: "30 minutes",
      },
    });
    const group = {
      ...c,
      claims: { ...c.claims, scope: { kind: "group" as const, groupId: uuidv7() } },
    };
    expect(await callTool(tools, "app_connect_link", { app: "gmail" }, group)).toMatchObject({
      ok: false,
    });
    expect(await callTool(tools, "app_connect_link", { app: "gmail" }, ctx())).toMatchObject({
      ok: false,
      error: expect.stringContaining("isn't available"),
    });
  });

  it("points the model at the link when an app isn't connected", async () => {
    const r = await callTool(
      tools,
      "calendar_events",
      { from: "2026-10-13", to: "2026-10-13" },
      ctx(),
    );
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("app_connect_link") });
  });
});

describe("set_time_zone", () => {
  it("rejects names that aren't IANA zones and refuses groups", async () => {
    expect(await callTool(tools, "set_time_zone", { time_zone: "IST" }, ctx())).toMatchObject({
      ok: false,
    });
    const group = {
      ...ctx(),
      claims: { ...ctx().claims, scope: { kind: "group" as const, groupId: uuidv7() } },
    };
    expect(
      await callTool(tools, "set_time_zone", { time_zone: "Asia/Kolkata" }, group),
    ).toMatchObject({ ok: false });
  });
});
