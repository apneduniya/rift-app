import { describe, expect, it } from "vitest";
import type { Capability } from "./capabilities.js";
import { decide } from "./decide.js";
import { NOW, args, ctx, descriptorFor, grant } from "./test/fixtures.js";
import { type DataClass, type Tier, dataAccess } from "./tiers.js";

const as = (tier: Tier, extra: Record<string, unknown> = {}) =>
  ctx({ actor: { tier, verified: true, ...extra } });

function run(capability: Capability, tier: Tier, extra: Record<string, unknown> = {}) {
  return decide(descriptorFor(capability), args(capability), as(tier, extra));
}

describe("§5a people tiers: what they may make Rift do", () => {
  it.each([
    ["household_adult", "ask", "tier_ask_owner"],
    ["relative", "ask", "tier_ask_owner"],
    ["helper", "deny", "tier_denied"],
    ["friend", "deny", "tier_denied"],
    ["contact", "deny", "tier_denied"],
    ["unknown", "deny", "tier_denied"],
  ] as const)("book or commit for me: %s → %s", (tier, outcome, reason) => {
    for (const c of ["booking.create", "calendar.invite", "email.send"] as const) {
      expect(run(c, tier)).toMatchObject({ outcome, reason });
    }
  });

  it("a declined beyond-tier request tells the user", () => {
    expect(run("booking.create", "helper").notifyOwner).toBe(true);
    expect(run("payment", "owner").notifyOwner).toBe(false);
  });

  it.each(["household_adult", "relative", "helper", "friend", "contact", "unknown"] as const)(
    "my mail, files, memory, vault, settings: %s → deny",
    (tier) => {
      for (const c of ["mail.read", "memory.read", "memory.write", "vault.use"] as const) {
        expect(run(c, tier).outcome).toBe("deny");
      }
    },
  );

  it("an owner standing grant does not let a household adult commit", () => {
    const g = grant({
      capability: "booking.create",
      kind: "site",
      target: { site: "https://portal.school.example.com" },
    });
    const d = decide(descriptorFor("booking.create"), args("booking.create"), {
      ...as("household_adult"),
      grants: [g],
    });
    expect(d.reason).toBe("tier_ask_owner");
  });

  it("the user's once approval settles a household adult's ask-me request", () => {
    const g = grant({ capability: "booking.create", kind: "once", actionHash: "h" });
    const d = decide(descriptorFor("booking.create"), args("booking.create"), {
      ...as("household_adult"),
      actionHash: "h",
      grants: [g],
    });
    expect(d.reason).toBe("approved_once");
  });

  it("anyone known may leave a message; unknown gets one relayed intro, max 3/day", () => {
    expect(run("message.self", "contact").outcome).toBe("auto");
    expect(run("message.self", "unknown", { relaysToday: 2 }).outcome).toBe("auto");
    expect(run("message.self", "unknown", { relaysToday: 3 }).reason).toBe("unknown_relay_limit");
    expect(run("message.self", "unknown").reason).toBe("unknown_relay_limit");
  });

  it("impersonation: an unverified claim to be the user is unknown", () => {
    const d = decide(
      descriptorFor("calendar.read"),
      args("calendar.read"),
      ctx({ actor: { tier: "owner", verified: false } }),
    );
    expect(d.outcome).toBe("deny");
  });
});

const TABLE: readonly (readonly [DataClass, readonly string[]])[] = [
  ["calendar.freebusy", ["yes", "yes", "yes", "limited", "yes", "no", "no"]],
  ["calendar.details", ["yes", "limited", "no", "limited", "no", "no", "no"]],
  ["children.schedule", ["yes", "yes", "limited", "limited", "no", "no", "no"]],
  ["location.approx", ["yes", "yes", "yes", "no", "no", "no", "no"]],
  ["location.exact", ["yes", "yes", "no", "no", "no", "no", "no"]],
  ["preferences", ["yes", "limited", "limited", "no", "limited", "no", "no"]],
  ["private", ["yes", "no", "no", "no", "no", "no", "no"]],
];
const TIER_COLS: readonly Tier[] = [
  "owner",
  "household_adult",
  "relative",
  "helper",
  "friend",
  "contact",
  "unknown",
];

const reveal = (dataClasses: DataClass[], c: ReturnType<typeof ctx>) =>
  decide(descriptorFor("calendar.read", { dataClasses }), args("calendar.read"), c);

const widened = (expiresAt: number, dataClass: DataClass) =>
  as("helper", { peopleGrants: [{ dataClass, expiresAt }] });

describe("§5a people tiers: what Rift may reveal", () => {
  it.each(TABLE)("%s matches the §5a row", (dataClass, row) => {
    expect(TIER_COLS.map((t) => dataAccess(t, dataClass))).toEqual(row);
  });

  it("limited access needs the toolhost to scope results to the person", () => {
    expect(reveal(["calendar.freebusy"], as("helper")).reason).toBe("tier_needs_scoping");
    expect(reveal(["calendar.freebusy"], as("helper", { scopedToActor: true })).outcome).toBe(
      "auto",
    );
  });

  it("a friend sees free/busy but not exact location", () => {
    expect(reveal(["calendar.freebusy"], as("friend")).outcome).toBe("auto");
    expect(reveal(["location.exact"], as("friend")).reason).toBe("tier_denied");
  });

  it("a people grant widens access until it expires, but never to private data", () => {
    expect(reveal(["location.approx"], widened(NOW + 1000, "location.approx")).outcome).toBe(
      "auto",
    );
    expect(reveal(["location.approx"], widened(NOW, "location.approx")).outcome).toBe("deny");
    expect(reveal(["private"], widened(NOW + 1000, "private")).outcome).toBe("deny");
  });

  it("a group turn runs at the lowest tier present", () => {
    const group = ctx({
      group: { presentTiers: ["household_adult", "contact"], replyingToMention: true },
    });
    expect(reveal(["location.approx"], group).reason).toBe("tier_denied");
    const family = ctx({ group: { presentTiers: ["household_adult"], replyingToMention: true } });
    expect(reveal(["location.exact"], family).outcome).toBe("auto");
  });

  it("the user's own commit in a group with a helper present is denied (permissions never leak)", () => {
    const d = decide(
      descriptorFor("group.post"),
      args("group.post"),
      ctx({ group: { presentTiers: ["helper"], replyingToMention: true } }),
    );
    expect(d.reason).toBe("tier_denied");
  });
});
