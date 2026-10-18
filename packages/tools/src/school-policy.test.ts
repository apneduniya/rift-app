import { type DecisionContext, decide } from "@rift/policy";
import { describe, expect, it } from "vitest";
import { decisionContext } from "./policy-context.js";
import type { ToolContext } from "./context.js";
import {
  schoolCalendarLink,
  schoolFileItems,
  schoolMailItems,
  schoolSummary,
} from "./tools/school.js";

/**
 * Policy table for the School tools (conventions §4, ADR-0023): the owner, a tainted turn, each
 * automation mode and the school mail run. All are own-data reads or internal writes: nothing
 * reaches anyone, so nothing asks; a school mail run's manifest covers note.write only.
 */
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

const tainted: Partial<DecisionContext> = { taint: { tainted: true, typedSlotsOnly: false } };

/** The decision context the toolhost builds for a school mail run. */
const mailRun = (): DecisionContext =>
  decisionContext(
    {
      claims: {
        userId: "0192f000-0000-7000-8000-000000000001",
        turnId: "0192f000-0000-7000-8000-000000000002",
        conversationId: "0192f000-0000-7000-8000-000000000003",
        scope: { kind: "private" },
        tainted: true,
        run: { kind: "school_mail" },
      },
      now: new Date(),
    } as ToolContext,
    "hash",
  );

const item = { kind: "test" as const, title: "Maths WA2" };

describe("School tools policy (ADR-0023)", () => {
  it("lets the owner read and file, also in a tainted turn", () => {
    expect(decide(schoolSummary.policy, {}, ctx()).outcome).toBe("auto");
    expect(decide(schoolSummary.policy, {}, ctx(tainted)).outcome).toBe("auto");
    expect(decide(schoolFileItems.policy, { items: [item] }, ctx(tainted)).outcome).toBe("auto");
    expect(decide(schoolCalendarLink.policy, {}, ctx()).outcome).toBe("auto");
  });

  it("does nothing in a routine run whose manifest doesn't cover it, in any mode", () => {
    for (const mode of ["do_it", "draft_for_me", "just_tell_me"] as const) {
      expect(decide(schoolSummary.policy, {}, ctx(automation(mode))).outcome).toBe("deny");
      expect(
        decide(schoolFileItems.policy, { items: [item] }, ctx(automation(mode))).outcome,
      ).not.toBe("auto");
      expect(decide(schoolCalendarLink.policy, {}, ctx(automation(mode))).outcome).not.toBe("auto");
    }
  });

  it("maps a school mail run to an unattended run whose manifest is note.write only", () => {
    const c = mailRun();
    expect(c.run).toMatchObject({
      kind: "automation",
      mode: "do_it",
      manifest: [{ capability: "note.write", target: {} }],
    });
    expect(c.taint.tainted).toBe(true);
    const args = { mail: "m1", child: "c1", items: [item] };
    expect(decide(schoolMailItems.policy, args, c).outcome).toBe("auto");
    expect(schoolMailItems.policy.capability).toBe("note.write");
    expect(schoolMailItems.policy.effect).toBe("internal");
  });
});
