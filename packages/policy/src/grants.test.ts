import { describe, expect, it } from "vitest";
import { defaultGrantExpiry, chatGrantExpiry } from "./grant-expiry.js";
import { DAY, HOUR, grantMismatch, type GrantQuery } from "./grants.js";
import { MS_TAN, NOW, grant } from "./test/fixtures.js";

describe("§2 default grant expiry", () => {
  it.each([
    ["once", NOW + 24 * HOUR],
    ["recipient", NOW + 90 * DAY],
    ["domain", NOW + 90 * DAY],
    ["site", NOW + 90 * DAY],
    ["household", NOW + 90 * DAY],
    ["routine", null],
    ["calendar", null],
  ] as const)("%s → %s", (kind, expected) => {
    expect(defaultGrantExpiry(kind, { now: NOW })).toBe(expected);
  });

  it("this chat: 2 h after the last message", () => {
    expect(defaultGrantExpiry("chat", { now: NOW, lastMessageAt: NOW - HOUR })).toBe(NOW + HOUR);
    expect(chatGrantExpiry(NOW)).toBe(NOW + 2 * HOUR);
  });

  it("this task: task end or 24 h, whichever is first", () => {
    expect(defaultGrantExpiry("task", { now: NOW })).toBe(NOW + 24 * HOUR);
    expect(defaultGrantExpiry("task", { now: NOW, taskEndsAt: NOW + HOUR })).toBe(NOW + HOUR);
  });

  it("household may be non-expiring when the user chooses it", () => {
    expect(defaultGrantExpiry("household", { now: NOW, householdNonExpiring: true })).toBeNull();
  });

  it("time window: as stated, and a stated end is required", () => {
    expect(defaultGrantExpiry("time_window", { now: NOW, statedUntil: NOW + 2 * DAY })).toBe(
      NOW + 2 * DAY,
    );
    expect(() => defaultGrantExpiry("time_window", { now: NOW })).toThrow(RangeError);
    expect(() => defaultGrantExpiry("time_window", { now: NOW, statedUntil: NOW })).toThrow(
      RangeError,
    );
  });
});

const q = (over: Partial<GrantQuery> = {}): GrantQuery => ({
  capability: "email.send",
  scope: { account: "you@example.com", recipients: [MS_TAN] },
  now: NOW,
  ...over,
});

describe("grant matching", () => {
  const base = grant({
    capability: "email.send",
    kind: "recipient",
    target: { recipients: [MS_TAN] },
  });

  it("matches case-insensitively on recipients", () => {
    expect(
      grantMismatch(
        base,
        q({ scope: { account: "you@example.com", recipients: ["MS.TAN@School.Example.com"] } }),
      ),
    ).toBeUndefined();
  });

  it.each([
    ["capability", { capability: "calendar.invite" as const }],
    ["expired", { now: base.expiresAt ?? 0 }],
    ["target", { scope: { account: "you@example.com", recipients: [] } }],
    ["account", { scope: { recipients: [MS_TAN], account: "x@example.com" } }],
  ])("reports %s", (why, over) => {
    expect(grantMismatch(base, q(over))).toBe(why);
  });

  it("domain grant: exact domain, no suffix match", () => {
    const g = grant({
      capability: "email.send",
      kind: "domain",
      target: { domain: "school.example.com" },
    });
    expect(grantMismatch(g, q())).toBeUndefined();
    expect(
      grantMismatch(
        g,
        q({ scope: { account: "you@example.com", recipients: ["a@evil-school.example.com"] } }),
      ),
    ).toBe("target");
    expect(
      grantMismatch(
        g,
        q({ scope: { account: "you@example.com", recipients: ["a@sub.school.example.com"] } }),
      ),
    ).toBe("target");
  });

  it("a grant without an account does not cover an action from an account", () => {
    const { account: _a, ...noAccount } = base;
    expect(grantMismatch(noAccount, q())).toBe("account");
  });

  it("routine grant binds to the routine version", () => {
    const g = grant({
      capability: "email.send",
      kind: "routine",
      routineId: "r",
      routineVersion: 2,
      target: { recipients: [MS_TAN] },
    });
    expect(grantMismatch(g, q({ routineId: "r", routineVersion: 2 }))).toBeUndefined();
    expect(grantMismatch(g, q({ routineId: "r", routineVersion: 3 }))).toBe("binding");
  });

  it("once grants are single use even without maxUses", () => {
    const once = grant({ capability: "email.send", kind: "once", actionHash: "h" });
    expect(grantMismatch(once, q({ actionHash: "h" }))).toBeUndefined();
    expect(grantMismatch({ ...once, uses: 1 }, q({ actionHash: "h" }))).toBe("uses_exhausted");
  });

  it.each(["once", "chat", "task", "recipient", "domain", "time_window"] as const)(
    "a %s grant with no expiry is treated as expired",
    (kind) => {
      const g = { ...base, kind, expiresAt: null, chatId: "c", taskId: "t", actionHash: "h" };
      expect(grantMismatch(g, q({ chatId: "c", taskId: "t", actionHash: "h" }))).toBe("expired");
    },
  );

  const invite = { capability: "calendar.invite" as const };

  it("household, routine and calendar grants may have no fixed expiry", () => {
    const g = { ...base, ...invite, kind: "household" as const, expiresAt: null };
    expect(grantMismatch(g, q(invite))).toBeUndefined();
  });

  it("unused grants lapse after 90 days", () => {
    const g = {
      ...base,
      ...invite,
      kind: "household" as const,
      expiresAt: null,
      createdAt: NOW - 100 * DAY,
      lastUsedAt: NOW - 10 * DAY,
    };
    expect(grantMismatch(g, q(invite))).toBeUndefined();
    expect(grantMismatch({ ...g, lastUsedAt: NOW - 90 * DAY }, q(invite))).toBe("unused_too_long");
  });
});
