import { describe, expect, it } from "vitest";
import { localDate, toUtc } from "./time.js";
import {
  agoText,
  freeParents,
  isPickup,
  type WeekEntry,
  type WeekMember,
  weekDays,
  weekFlags,
} from "./week.js";

const members: WeekMember[] = [
  { id: "maya", name: "Maya", role: "admin", colour: "coral" },
  { id: "arjun", name: "Arjun", role: "co_admin", colour: "sky" },
  { id: "ethan", name: "Ethan", role: "child_profile", colour: "gold" },
];
const t = (h: number, m = 0) => new Date(Date.UTC(2026, 9, 22, h, m));
const item = (
  id: string,
  owner: string,
  title: string | null,
  from: Date,
  to: Date,
  extra: Partial<WeekEntry> = {},
): WeekEntry => ({
  id,
  ownerMemberId: owner,
  title,
  busy: title === null,
  startsAt: from,
  endsAt: to,
  allDay: false,
  removedAt: null,
  ...extra,
});

describe("week flags (for now)", () => {
  it("knows a pickup from its title", () => {
    expect(isPickup("Swim pickup, Ethan")).toBe(true);
    expect(isPickup("Drop-off at school")).toBe(true);
    expect(isPickup("Swim class")).toBe(false);
    expect(isPickup(null)).toBe(false);
  });

  it("flags a pickup its owner can't do, and a plain clash", () => {
    const items = [
      item("call", "maya", null, t(7, 30), t(8, 30)),
      item("pickup", "maya", "Swim pickup, Ethan", t(8), t(8, 30)),
      item("a", "arjun", "Gym", t(10), t(11)),
      item("b", "arjun", "Dentist", t(10, 30), t(11, 30)),
      item("gone", "arjun", "Old", t(10), t(11), { removedAt: t(1) }),
      item("day", "arjun", "Holiday", t(0), t(23), { allDay: true }),
    ];
    expect(weekFlags(items, members)).toEqual([
      { kind: "pickup_gap", memberId: "maya", itemIds: ["call", "pickup"] },
      { kind: "clash", memberId: "arjun", itemIds: ["a", "b"] },
    ]);
  });

  it("flags a pickup a child owns, and finds a free parent", () => {
    const pickup = item("p", "ethan", "School pickup", t(8), t(8, 30));
    const items = [pickup, item("call", "maya", null, t(8), t(9))];
    expect(weekFlags(items, members)).toEqual([
      { kind: "pickup_gap", memberId: "ethan", itemIds: ["p"] },
    ]);
    expect(freeParents(pickup, items, members).map((m) => m.id)).toEqual(["arjun"]);
  });
});

describe("week days and times", () => {
  it("starts on the viewer's today in their zone", () => {
    const now = new Date("2026-10-21T17:30:00Z"); // Thu 01:30 in Singapore
    const days = weekDays(now, "Asia/Singapore");
    expect(days).toHaveLength(7);
    expect(days[0]?.date).toBe("2026-10-22");
    expect(days[0]?.start.toISOString()).toBe("2026-10-21T16:00:00.000Z");
    expect(days[6]?.date).toBe("2026-10-28");
    expect(localDate(now, "Europe/London")).toBe("2026-10-21");
    expect(toUtc("2026-10-22T09:00", "Asia/Singapore")?.toISOString()).toBe(
      "2026-10-22T01:00:00.000Z",
    );
  });

  it("says how long ago", () => {
    const now = new Date("2026-10-22T10:00:00Z");
    expect(agoText(null, now)).toBe("not updated yet");
    expect(agoText(new Date("2026-10-22T09:55:00Z"), now)).toBe("updated 5 min ago");
    expect(agoText(new Date("2026-10-22T07:00:00Z"), now)).toBe("updated 3 h ago");
  });
});
