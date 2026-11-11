import { type DecisionContext, decide } from "@rift/policy";
import { describe, expect, it } from "vitest";
import { familyWeekAskHandover, familyWeekSummary } from "./tools/week.js";
import { calendarSetEventColour } from "./week/colours.js";
import type { ToolContext } from "./context.js";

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
  ask_member_id: "0192f000-0000-7000-8000-000000000002",
  ask_name: "Arjun",
  take: false,
  direct: false,
  moves_off_mine: true,
  moves_off_owner: false,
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
    // Its facts come from the prepared args alone; it reads nothing from the context.
    ...familyWeekAskHandover.facts?.(args, {} as ToolContext),
  }).outcome;

describe("family_week_ask_handover policy", () => {
  it("asks the owner on a card, also in a tainted turn", () => {
    expect(ask(ctx())).toBe("ask");
    expect(ask(ctx({ taint: { tainted: true, typedSlotsOnly: false } }))).toBe("ask");
  });

  it("says on the card what the one yes covers: the ask, and the move off your calendar", () => {
    expect(familyWeekAskHandover.card?.(handover)).toBe(
      "🔁 Ask Arjun in their own chat to take “Swim pickup” (Thu 22 Oct, 4 pm to 4:30 pm) from you?\nIf they say yes, it moves to their calendar and comes off yours.",
    );
    expect(
      familyWeekAskHandover.card?.({ ...handover, moves_off_mine: false, owner_name: "Ethan" }),
    ).not.toMatch(/comes off/);
    expect(
      familyWeekAskHandover.card?.({
        ...handover,
        take: true,
        to_name: "Maya",
        moves_off_mine: false,
      }),
    ).toBe(
      "🔁 Ask Arjun in their own chat to give you “Swim pickup” (Thu 22 Oct, 4 pm to 4:30 pm)?",
    );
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

describe("calendar_set_event_colour policy (owner colours)", () => {
  const colour = {
    account: "maya@example.com",
    toolkit: "googlecalendar",
    event_id: "e1",
    title: "Swim pickup",
    start: null,
    end: null,
    others: [],
    colour: "sky" as const,
    owner: "Arjun",
  };
  const paint = (c: DecisionContext) => decide(calendarSetEventColour.policy, colour, c).outcome;

  it("is a write to your own calendar, done and listed, nobody told", () => {
    expect(calendarSetEventColour.policy.capability).toBe("calendar.write_own");
    expect(paint(ctx())).toBe("auto_notify");
  });

  it("isn't done by a routine or for another tier", () => {
    expect(paint(ctx({ actor: { tier: "household_adult", verified: true } }))).not.toMatch(/^auto/);
    expect(paint(ctx(automation("do_it")))).not.toMatch(/^auto/);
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
