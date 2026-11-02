import { gmailAlertQuery, gmailSchoolQuery, schoolMailMatch } from "@rift/core";
import { describe, expect, it } from "vitest";
import { extraFixtureMails, fixtureEvents, fixtureMail } from "./dev-fixtures.js";

const now = new Date("2026-10-18T04:00:00Z"); // Sunday, noon in Singapore
const DAY = 86_400_000;

type Mail = { messageId: string; sender: string; subject: string; messageTimestamp: string };
type Event = { summary: string; start: { dateTime: string } };

describe("dev fixtures (fake-connected Gmail and Google Calendar)", () => {
  it("answers the profile scan's 90-day inbox read, newest first, inside the window", () => {
    const { messages } = fixtureMail(
      { query: "newer_than:90d -category:promotions -category:social" },
      now,
    ) as { messages: Mail[] };
    expect(messages.length).toBeGreaterThanOrEqual(8);
    for (const m of messages) {
      const at = Date.parse(m.messageTimestamp);
      expect(at).toBeLessThanOrEqual(now.getTime());
      expect(at).toBeGreaterThan(now.getTime() - 90 * DAY);
    }
    expect(messages.some((m) => /Mira/.test(m.subject))).toBe(true);
    expect(messages.some((m) => /Aarav/.test(m.subject))).toBe(true);
  });

  it("answers the mail alert search: only mail after its time, minutes-old extras included", () => {
    const bill = {
      id: "bill",
      daysAgo: 0,
      hour: 0,
      minutesAgo: 2,
      sender: "SP Group <bills@spgroup.example.com>",
      subject: "Your bill is ready",
      body: "SGD 182.40 due",
    };
    const { messages } = fixtureMail(
      { query: gmailAlertQuery(new Date(now.getTime() - 10 * 60_000)) },
      now,
      [bill],
    ) as { messages: Mail[] };
    expect(messages.map((m) => m.messageId)).toEqual(["fixture-bill"]);
    expect(Date.parse(messages[0]?.messageTimestamp ?? "")).toBe(now.getTime() - 2 * 60_000);
  });

  it("keeps to newer_than and search words, like Gmail", () => {
    const week = fixtureMail({ query: "newer_than:7d" }, now) as { messages: Mail[] };
    expect(week.messages.length).toBeGreaterThan(0);
    expect(
      week.messages.every((m) => Date.parse(m.messageTimestamp) > now.getTime() - 7 * DAY),
    ).toBe(true);
    const swim = fixtureMail({ query: "newer_than:30d swimming" }, now) as { messages: Mail[] };
    expect(swim.messages.map((m) => m.subject)).toEqual([
      "Mira's swimming lessons: Saturday 9am, Term 4",
    ]);
  });

  it("answers the School page's search with mail the school matcher accepts", () => {
    const { messages } = fixtureMail(
      { query: gmailSchoolQuery(14), include_payload: true },
      now,
    ) as { messages: (Mail & { messageText?: string })[] };
    expect(messages.length).toBeGreaterThanOrEqual(3);
    for (const m of messages) {
      expect(schoolMailMatch({ from: m.sender, subject: m.subject })).not.toBeNull();
      expect(m.messageText).toBeTruthy();
    }
  });

  it("lists this week's family events in order, within the asked window", () => {
    const timeMin = new Date(now.getTime() - DAY).toISOString();
    const timeMax = new Date(now.getTime() + 7 * DAY).toISOString();
    const { items } = fixtureEvents({ timeMin, timeMax }, now) as { items: Event[] };
    const starts = items.map((e) => Date.parse(e.start.dateTime));
    expect(starts).toEqual(starts.toSorted((a, b) => a - b));
    for (const at of starts) {
      expect(at).toBeGreaterThanOrEqual(Date.parse(timeMin));
      expect(at).toBeLessThan(Date.parse(timeMax));
    }
    const titles = items.map((e) => e.summary);
    expect(titles).toContain("Mira: swimming");
    expect(titles).toContain("Aarav: football training (U12)");
    expect(titles).toContain("Mira: dentist check-up");
  });

  it("adds a test run's extra mails from a file, newest first, and ignores a bad file", () => {
    const file = JSON.stringify([
      { id: "x1", daysAgo: 0, hour: 7, sender: "a@example.com", subject: "Extra", body: "b" },
      { id: "bad", daysAgo: "0" },
    ]);
    const extra = extraFixtureMails("/extra.json", () => file);
    expect(extra.map((m) => m.id)).toEqual(["x1"]);
    const { messages } = fixtureMail({ query: "newer_than:7d" }, now, extra) as {
      messages: Mail[];
    };
    expect(messages[0]?.subject).toBe("Extra");
    expect(extraFixtureMails(undefined, () => file)).toEqual([]);
    expect(
      extraFixtureMails("/x", () => {
        throw new Error("missing");
      }),
    ).toEqual([]);
    expect(extraFixtureMails("/x", () => "{not json")).toEqual([]);
  });
});
