import { describe, expect, it } from "vitest";
import { firstOccurrence, nextOccurrence } from "./recurrence.js";

const sg = "Asia/Singapore";
const at = (iso: string) => new Date(iso);

describe("nextOccurrence", () => {
  it("weekly on Thursdays at the same local time", () => {
    // Thu 15 Oct 2026, 8pm SGT → Thu 22 Oct, 8pm SGT
    expect(
      nextOccurrence(
        at("2026-10-15T12:00:00Z"),
        "FREQ=WEEKLY;BYDAY=TH",
        sg,
        at("2026-10-15T12:00:01Z"),
      )?.toISOString(),
    ).toBe("2026-10-22T12:00:00.000Z");
  });

  it("several weekdays", () => {
    // Mon 12 Oct 7am SGT, MO,WE → Wed 14 Oct 7am SGT
    expect(
      nextOccurrence(
        at("2026-10-11T23:00:00Z"),
        "FREQ=WEEKLY;BYDAY=MO,WE",
        sg,
        at("2026-10-11T23:00:01Z"),
      )?.toISOString(),
    ).toBe("2026-10-13T23:00:00.000Z");
  });

  it("daily, and skips past occurrences after downtime", () => {
    expect(
      nextOccurrence(
        at("2026-10-10T01:00:00Z"),
        "FREQ=DAILY",
        sg,
        at("2026-10-12T02:00:00Z"),
      )?.toISOString(),
    ).toBe("2026-10-13T01:00:00.000Z");
  });

  it("keeps the local time across a DST change", () => {
    // London 9am: 24 Oct 2026 is BST (08:00Z); the next week is GMT (09:00Z).
    expect(
      nextOccurrence(
        at("2026-10-24T08:00:00Z"),
        "FREQ=WEEKLY",
        "Europe/London",
        at("2026-10-24T08:00:01Z"),
      )?.toISOString(),
    ).toBe("2026-10-31T09:00:00.000Z");
  });

  it("monthly and yearly", () => {
    expect(
      nextOccurrence(
        at("2026-10-12T01:00:00Z"),
        "FREQ=MONTHLY",
        sg,
        at("2026-10-12T01:00:01Z"),
      )?.toISOString(),
    ).toBe("2026-11-12T01:00:00.000Z");
    expect(
      nextOccurrence(
        at("2026-10-12T01:00:00Z"),
        "FREQ=YEARLY",
        sg,
        at("2026-10-12T01:00:01Z"),
      )?.toISOString(),
    ).toBe("2027-10-12T01:00:00.000Z");
  });

  it("returns null for rules it doesn't understand", () => {
    expect(
      nextOccurrence(at("2026-10-12T01:00:00Z"), "FREQ=HOURLY", sg, at("2026-10-12T01:00:01Z")),
    ).toBeNull();
    expect(
      nextOccurrence(
        at("2026-10-12T01:00:00Z"),
        "FREQ=WEEKLY;BYDAY=XX",
        sg,
        at("2026-10-12T01:00:01Z"),
      ),
    ).toBeNull();
  });
});

describe("firstOccurrence", () => {
  it("today at the given time if still ahead", () => {
    // Mon 12 Oct 2026, 6am SGT → 7:30am today
    expect(
      firstOccurrence("FREQ=DAILY", "07:30", sg, new Date("2026-10-11T22:00:00Z"))?.toISOString(),
    ).toBe("2026-10-11T23:30:00.000Z");
  });
  it("tomorrow if today's time has passed", () => {
    expect(
      firstOccurrence("FREQ=DAILY", "07:30", sg, new Date("2026-10-12T02:00:00Z"))?.toISOString(),
    ).toBe("2026-10-12T23:30:00.000Z");
  });
  it("the next listed weekday", () => {
    // Mon 12 Oct → Sun 18 Oct 7pm SGT
    expect(
      firstOccurrence(
        "FREQ=WEEKLY;BYDAY=SU",
        "19:00",
        sg,
        new Date("2026-10-12T02:00:00Z"),
      )?.toISOString(),
    ).toBe("2026-10-18T11:00:00.000Z");
  });
  it("rejects bad times", () => {
    expect(firstOccurrence("FREQ=DAILY", "7.30", sg, new Date())).toBeNull();
  });
});
