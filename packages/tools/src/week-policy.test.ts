import { type DecisionContext, decide } from "@rift/policy";
import { describe, expect, it } from "vitest";
import { familyWeekAskHandover, familyWeekSummary } from "./tools/week.js";

/**
 * Policy table for the Family Week tools (conventions §4): the owner, another tier, a tainted
 * run and each automation mode, through the tools' own descriptors and facts.
 */
const handover = {
  item_id: "0192f000-0000-7000-8000-000000000001",
  title: "Swim pickup",
  when: "Thu 22 Oct, 4 pm to 4:30 pm",
  to_member_id: "0192f000-0000-7000-8000-000000000002",
  to_name: "Arjun",
  owner_name: "Maya",
  direct: false,
  reachable: true,
};

function ctx(over: Partial<DecisionContext> = {}): DecisionContext {
  return {
    now: Date.now(),
    actor: { tier: "owner", verified: true },
    run: { kind: "interactive", chatId: "chat" },
    taint: { tainted: false, typedSlotsOnly: false },
    grants: [],
    ...over,
  };
}

const automation = (mode: "do_it" | "draft_for_me" | "just_tell_me"): Partial<DecisionContext> => ({
  run: {
    kind: "automation",
    mode,
    routineId: "r1",
    routineVersion: 0,
    manifest: [],
    preview: false,
  },
});

const ask = (c: DecisionContext, args = handover) =>
  decide(familyWeekAskHandover.policy, args, {
    ...c,
    ...familyWeekAskHandover.facts?.(args),
  }).outcome;

describe("family_week_ask_handover policy", () => {
  it("asks the owner on a card, also in a tainted turn", () => {
    expect(ask(ctx())).toBe("ask");
    expect(ask(ctx({ taint: { tainted: true, typedSlotsOnly: false } }))).toBe("ask");
  });

  it("never messages someone who hasn't messaged Otie", () => {
    expect(ask(ctx(), { ...handover, reachable: false })).toBe("deny");
  });

  it("isn't done for another tier or by a routine", () => {
    expect(ask(ctx({ actor: { tier: "household_adult", verified: true } }))).not.toBe("auto");
    for (const mode of ["do_it", "draft_for_me", "just_tell_me"] as const)
      expect(ask(ctx(automation(mode)))).not.toBe("auto");
  });
});

const read = (c: DecisionContext) => decide(familyWeekSummary.policy, {}, c).outcome;

describe("family_week_summary policy", () => {
  it("reads for the owner, tainted or not; routines only with calendar reads approved", () => {
    expect(read(ctx())).toBe("auto");
    expect(read(ctx({ taint: { tainted: true, typedSlotsOnly: false } }))).toBe("auto");
    for (const mode of ["do_it", "draft_for_me", "just_tell_me"] as const) {
      expect(read(ctx(automation(mode)))).toBe("deny");
      const run = automation(mode).run;
      if (run?.kind !== "automation") throw new Error("automation");
      const approved = { ...run, manifest: [{ capability: "calendar.read" as const, target: {} }] };
      expect(read(ctx({ run: approved }))).toBe("auto");
    }
  });

  it("is untrusted output: it taints the run", () => {
    expect(familyWeekSummary.policy.untrustedOutput).toBe(true);
  });
});
