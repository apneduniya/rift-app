import { describe, expect, it } from "vitest";
import {
  DEFAULT_WARM_POLICY as P,
  type FleetState,
  type HouseholdActivity,
  localHour,
  monthProgress,
  shortestWindow,
  warmWindow,
} from "./warm.js";

const MIN = 60_000;
/** 2026-10-18 in Singapore (UTC+8) at the given local hour. */
const sgAt = (hour: number) => new Date(Date.UTC(2026, 9, 18, (hour + 24 - 8) % 24, 30));

/** A household that uses Otie at 07:00 and 19:00–20:00 Singapore time, 4 turns each over 14 days. */
const family = (over: Partial<HouseholdActivity> = {}): HouseholdActivity => {
  const turnsByHour = Array.from({ length: 24 }, () => 0);
  turnsByHour[7] = 4;
  turnsByHour[19] = 4;
  turnsByHour[20] = 4;
  turnsByHour[13] = 1;
  return { timeZone: "Asia/Singapore", turnsByHour, recentTurns: 0, ...over };
};
const fleet = (over: Partial<FleetState> = {}): FleetState => ({
  spentUsd: 5,
  budgetUsd: 20,
  monthElapsed: 0.5,
  startsLastDay: 50,
  startsPerDay: 200,
  ...over,
});

describe("warmWindow (adaptive warm window)", () => {
  const cases: Array<{
    name: string;
    hour: number;
    activity?: HouseholdActivity | null;
    fleet?: FleetState | null;
    want: [number, string];
  }> = [
    {
      name: "an hour the family uses Otie",
      hour: 19,
      activity: family(),
      want: [P.activeMs, "active_hours"],
    },
    {
      name: "the hour before one they use",
      hour: 18,
      activity: family(),
      want: [P.activeMs, "active_hours"],
    },
    {
      name: "a daytime hour they rarely use",
      hour: 13,
      activity: family(),
      want: [P.quietMs, "quiet"],
    },
    { name: "night", hour: 2, activity: family(), want: [P.nightMs, "night"] },
    {
      name: "a conversation going on, even at night",
      hour: 2,
      activity: family({ recentTurns: 2 }),
      want: [P.activeMs, "conversation"],
    },
    {
      name: "a night owl's usual hour is active",
      hour: 23,
      activity: family({ turnsByHour: family().turnsByHour.map((n, h) => (h === 23 ? 5 : n)) }),
      want: [P.activeMs, "active_hours"],
    },
    {
      name: "a new household by day",
      hour: 13,
      activity: family({ turnsByHour: Array.from({ length: 24 }, () => 0) }),
      want: [P.activeMs, "new_household"],
    },
    {
      name: "a new household at night",
      hour: 3,
      activity: family({ turnsByHour: Array.from({ length: 24 }, () => 0) }),
      want: [P.nightMs, "night"],
    },
    {
      name: "no activity row: the hour is read in UTC (22:30 SGT is 14:30 UTC, daytime)",
      hour: 22,
      activity: null,
      want: [P.activeMs, "new_household"],
    },
    {
      name: "over the month's budget: everyone gets the night window",
      hour: 19,
      activity: family(),
      fleet: fleet({ spentUsd: 20 }),
      want: [P.nightMs, "over_budget"],
    },
    {
      name: "spending ahead of the calendar: at most the quiet window",
      hour: 19,
      activity: family(),
      fleet: fleet({ spentUsd: 14, monthElapsed: 0.5 }),
      want: [P.quietMs, "over_pace"],
    },
    {
      name: "on pace: the household's own window",
      hour: 19,
      activity: family(),
      fleet: fleet({ spentUsd: 11, monthElapsed: 0.5 }),
      want: [P.activeMs, "active_hours"],
    },
    {
      name: "close to the daily start limit: at least the active window",
      hour: 13,
      activity: family(),
      fleet: fleet({ startsLastDay: 170, spentUsd: 14 }),
      want: [P.activeMs, "start_pressure"],
    },
    {
      name: "the budget wins over the start limit",
      hour: 13,
      activity: family(),
      fleet: fleet({ startsLastDay: 199, spentUsd: 25 }),
      want: [P.nightMs, "over_budget"],
    },
    {
      name: "no prices known: no cost cap",
      hour: 19,
      activity: family(),
      fleet: fleet({ spentUsd: null, startsPerDay: null }),
      want: [P.activeMs, "active_hours"],
    },
  ];
  for (const c of cases)
    it(c.name, () => {
      const d = warmWindow(sgAt(c.hour), c.activity ?? null, c.fleet ?? null);
      expect([d.ms, d.reason]).toEqual(c.want);
    });

  it("never exceeds maxMs (keep it under the provider's safety auto-stop)", () => {
    const d = warmWindow(sgAt(19), family(), null, { ...P, activeMs: 60 * MIN });
    expect(d.ms).toBe(P.maxMs);
  });

  it("supports a night that does not wrap midnight", () => {
    const p = { ...P, nightFrom: 1, nightTo: 6 };
    expect(warmWindow(sgAt(3), family(), null, p).reason).toBe("night");
    expect(warmWindow(sgAt(23), family(), null, p).reason).toBe("quiet");
  });

  it("defaults: short at night, never zero, under Boat's 30-minute safety stop", () => {
    expect(P.nightMs).toBeGreaterThan(0);
    expect(P.activeMs).toBeLessThanOrEqual(P.maxMs);
    expect(P.maxMs).toBeLessThan(30 * MIN);
    expect(shortestWindow(P)).toBe(P.nightMs);
  });
});

describe("warm window helpers", () => {
  it("reads the local hour in the household's zone, UTC for an unknown zone", () => {
    const at = new Date(Date.UTC(2026, 9, 18, 23, 15));
    expect(localHour(at, "Asia/Singapore")).toBe(7);
    expect(localHour(at, "Asia/Kolkata")).toBe(4);
    expect(localHour(at, "Not/AZone")).toBe(23);
  });

  it("measures the month in UTC", () => {
    const m = monthProgress(new Date(Date.UTC(2026, 9, 16, 12)));
    expect(m.start.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(m.elapsed).toBeCloseTo(15.5 / 31, 5);
  });
});
