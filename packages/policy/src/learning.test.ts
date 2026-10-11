import { describe, expect, it } from "vitest";
import type { Capability } from "./capabilities.js";
import { DAY } from "./grants.js";
import { type ApprovalEvent, type LearningInput, learningOffer } from "./learning.js";
import { MS_TAN, NOW } from "./test/fixtures.js";

const ev = (
  daysAgo: number,
  kind: ApprovalEvent["kind"] = "approved",
  capability: Capability = "email.send",
): ApprovalEvent => ({
  capability,
  account: "you@example.com",
  scopeKey: MS_TAN,
  at: NOW - daysAgo * DAY,
  kind,
});

const input = (history: ApprovalEvent[], over: Partial<LearningInput> = {}): LearningInput => ({
  capability: "email.send",
  account: "you@example.com",
  scopeKey: MS_TAN,
  now: NOW,
  history,
  newRecipient: false,
  tainted: false,
  groupTurn: false,
  alreadyGranted: false,
  ...over,
});

const three = [ev(20), ev(10), ev(1)];

describe("§5 learning grants: offer, never auto-grant", () => {
  it("offers a 90-day per-recipient grant after 3 unedited approvals in 30 days", () => {
    expect(learningOffer(input(three))).toEqual({
      offer: true,
      reason: "offer",
      kind: "recipient",
      expiresAt: NOW + 90 * DAY,
    });
  });

  it("offers a per-site grant for site capabilities", () => {
    const site = [
      ev(3, "approved", "vault.use"),
      ev(2, "approved", "vault.use"),
      ev(1, "approved", "vault.use"),
    ];
    expect(learningOffer(input(site, { capability: "vault.use" }))).toMatchObject({
      offer: true,
      kind: "site",
    });
  });

  it("needs all three inside the 30-day window", () => {
    expect(learningOffer(input([ev(31), ev(10), ev(1)])).reason).toBe("not_enough_approvals");
  });

  it.each(["edited", "cancelled", "undo_sent"] as const)("%s resets the count", (kind) => {
    expect(learningOffer(input([ev(20), ev(15), ev(12, kind), ev(10), ev(1)])).reason).toBe(
      "not_enough_approvals",
    );
    expect(learningOffer(input([ev(20, kind), ev(15), ev(10), ev(1)])).offer).toBe(true);
  });

  it("counts per capability, account and scope", () => {
    expect(learningOffer(input(three, { account: "other@example.com" })).offer).toBe(false);
    expect(learningOffer(input(three, { scopeKey: "other@example.com" })).offer).toBe(false);
  });

  it.each([
    ["new_recipient", { newRecipient: true }],
    ["tainted", { tainted: true }],
    ["group", { groupTurn: true }],
    ["already_granted", { alreadyGranted: true }],
  ] as const)("never offered: %s", (reason, over) => {
    expect(learningOffer(input(three, over))).toEqual({ offer: false, reason });
  });

  it.each([
    "payment",
    "external.delete",
    "group.post",
    "browser.submit",
    "apps.write",
    "calendar.write_family",
    "policy.change",
  ] as const)("never offered for %s", (capability) => {
    const h = [
      ev(3, "approved", capability),
      ev(2, "approved", capability),
      ev(1, "approved", capability),
    ];
    expect(learningOffer(input(h, { capability })).reason).toBe("excluded_capability");
  });

  it("a declined offer is not repeated for 60 days", () => {
    expect(learningOffer(input(three, { lastDeclinedAt: NOW - 59 * DAY })).reason).toBe(
      "declined_recently",
    );
    expect(learningOffer(input(three, { lastDeclinedAt: NOW - 60 * DAY })).offer).toBe(true);
  });
});
