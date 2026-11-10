import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import { args, ctx, descriptorFor, grant } from "./test/fixtures.js";

/** OT-010: in a tainted run, saving a routine (instructions Otie follows later) asks first. */
const routine = descriptorFor("reminder.self");
const tainted = { taint: { tainted: true, typedSlotsOnly: false } };

describe("saving a routine in a tainted run (OT-010)", () => {
  it("asks, with nothing to offer", () => {
    const d = decide(
      routine,
      args("reminder.self"),
      ctx({ ...tainted, standingInstructions: true }),
    );
    expect(d).toMatchObject({ outcome: "ask", reason: "tainted_routine", offer: [] });
  });

  it("a clean run saves it at once, as before", () => {
    const d = decide(routine, args("reminder.self"), ctx({ standingInstructions: true }));
    expect(d.outcome).toBe("auto");
  });

  it("a reminder to self that saves no instructions is unchanged by taint", () => {
    expect(decide(routine, args("reminder.self"), ctx(tainted)).outcome).toBe("auto");
  });

  it("the person's yes to that exact action saves it once", () => {
    const once = grant({ capability: "reminder.self", kind: "once", actionHash: "h1" });
    const d = decide(
      routine,
      args("reminder.self"),
      ctx({ ...tainted, standingInstructions: true, actionHash: "h1", grants: [once] }),
    );
    expect(d).toMatchObject({ outcome: "auto", reason: "approved_once" });
  });

  it("an unattended run never saves it", () => {
    const d = decide(
      routine,
      args("reminder.self"),
      ctx({
        ...tainted,
        standingInstructions: true,
        run: {
          kind: "automation",
          mode: "do_it",
          routineId: "r1",
          routineVersion: 1,
          manifest: [{ capability: "reminder.self", target: {} }],
          preview: false,
        },
      }),
    );
    expect(d.outcome).not.toBe("auto");
    expect(d.outcome).not.toBe("auto_notify");
  });
});
