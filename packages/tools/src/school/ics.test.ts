import { describe, expect, it } from "vitest";
import { parseIcs } from "./ics.js";

const ZONE = "Asia/Singapore";
const cal = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test School//EN", ...lines, "END:VCALENDAR"].join(
    "\r\n",
  );
const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];
const window = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-12-01T00:00:00Z") };

describe("parseIcs", () => {
  it("reads all-day dates in the family's zone", () => {
    const events = parseIcs(
      cal(
        ...vevent(
          "UID:sports-day@school.example",
          "DTSTART;VALUE=DATE:20261106",
          "DTEND;VALUE=DATE:20261107",
          "SUMMARY:Sports day",
          "CATEGORIES:Event,Whole school",
        ),
      ),
      window,
      ZONE,
    );
    expect(events).toEqual([
      {
        externalId: "sports-day@school.example",
        title: "Sports day",
        categories: ["Event", "Whole school"],
        start: new Date("2026-11-05T16:00:00Z"),
        end: new Date("2026-11-06T16:00:00Z"),
        allDay: true,
      },
    ]);
  });

  it("handles UTC, IANA zones, feed-defined zones and floating times", () => {
    const events = parseIcs(
      cal(
        "BEGIN:VTIMEZONE",
        "TZID:Singapore Standard Time",
        "BEGIN:STANDARD",
        "DTSTART:16010101T000000",
        "TZOFFSETFROM:+0800",
        "TZOFFSETTO:+0800",
        "END:STANDARD",
        "END:VTIMEZONE",
        ...vevent("UID:a", "DTSTART:20261102T010000Z", "DTEND:20261102T020000Z", "SUMMARY:UTC"),
        ...vevent(
          "UID:b",
          "DTSTART;TZID=Europe/London:20261102T090000",
          "DTEND;TZID=Europe/London:20261102T100000",
          "SUMMARY:London",
        ),
        ...vevent(
          "UID:c",
          "DTSTART;TZID=Singapore Standard Time:20261102T090000",
          "DTEND;TZID=Singapore Standard Time:20261102T100000",
          "SUMMARY:Windows zone",
        ),
        ...vevent("UID:d", "DTSTART:20261102T090000", "DURATION:PT30M", "SUMMARY:Floating"),
      ),
      window,
      ZONE,
    );
    const at = (title: string) => events.find((e) => e.title === title);
    expect(at("UTC")?.start.toISOString()).toBe("2026-11-02T01:00:00.000Z");
    expect(at("London")?.start.toISOString()).toBe("2026-11-02T09:00:00.000Z");
    expect(at("Windows zone")?.start.toISOString()).toBe("2026-11-02T01:00:00.000Z");
    expect(at("Floating")?.start.toISOString()).toBe("2026-11-02T01:00:00.000Z");
    expect(at("Floating")?.end.toISOString()).toBe("2026-11-02T01:30:00.000Z");
  });

  it("expands repeats with EXDATE and moved occurrences, across a DST change", () => {
    const events = parseIcs(
      cal(
        ...vevent(
          "UID:swim@school.example",
          "DTSTART;TZID=America/New_York:20261026T160000",
          "DTEND;TZID=America/New_York:20261026T170000",
          "RRULE:FREQ=WEEKLY;COUNT=6",
          "EXDATE;TZID=America/New_York:20261109T160000",
          "SUMMARY:Swim",
        ),
        ...vevent(
          "UID:swim@school.example",
          "RECURRENCE-ID;TZID=America/New_York:20261116T160000",
          "DTSTART;TZID=America/New_York:20261117T160000",
          "DTEND;TZID=America/New_York:20261117T170000",
          "SUMMARY:Swim (moved)",
        ),
      ),
      window,
      ZONE,
    );
    expect(events.map((e) => [e.title, e.start.toISOString()])).toEqual([
      // 26 Oct is before the window; 2 Nov is after the US clocks change (EST, UTC-5).
      ["Swim", "2026-11-02T21:00:00.000Z"],
      ["Swim (moved)", "2026-11-17T21:00:00.000Z"],
      ["Swim", "2026-11-23T21:00:00.000Z"],
      ["Swim", "2026-11-30T21:00:00.000Z"],
    ]);
    expect(new Set(events.map((e) => e.externalId)).size).toBe(4);
    expect(events[0]?.externalId).toBe("swim@school.example|2026-11-02T16:00:00");
  });

  it("stops an endless rule at the window", () => {
    const events = parseIcs(
      cal(
        ...vevent(
          "UID:daily",
          "DTSTART:20200101T010000Z",
          "DTEND:20200101T013000Z",
          "RRULE:FREQ=DAILY",
          "SUMMARY:Reading log",
        ),
      ),
      window,
      ZONE,
    );
    expect(events).toHaveLength(30);
  });

  it("skips cancelled events and refuses non-calendars", () => {
    expect(
      parseIcs(
        cal(...vevent("UID:x", "DTSTART:20261102T010000Z", "STATUS:CANCELLED", "SUMMARY:Off")),
        window,
        ZONE,
      ),
    ).toEqual([]);
    expect(() => parseIcs("<html>login</html>", window, ZONE)).toThrow();
  });
});
