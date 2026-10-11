import { describe, expect, it } from "vitest";
import { applyAutoReview } from "./auto-review.js";
import { CAPABILITIES } from "./capabilities.js";
import { decide } from "./decide.js";
import type { Decision, Outcome } from "./decision.js";
import { MODES } from "./descriptor.js";
import { MS_TAN, args, automation, ctx, descriptorFor, entry, grant } from "./test/fixtures.js";

const RANK: Record<Outcome, number> = { deny: 0, draft: 1, ask: 2, auto_notify: 3, auto: 4 };

describe("§4 auto-review can only downgrade", () => {
  const granted = decide(
    descriptorFor("email.send"),
    args("email.send"),
    ctx({
      grants: [
        grant({ capability: "email.send", kind: "recipient", target: { recipients: [MS_TAN] } }),
      ],
    }),
  );

  it("a flag turns an interactive granted send into a card", () => {
    expect(applyAutoReview(granted, "flag")).toMatchObject({
      outcome: "ask",
      reason: "auto_review_flagged",
      offer: [],
    });
    expect(applyAutoReview(granted, "flag").grantId).toBeUndefined();
  });

  it("ok leaves the decision unchanged", () => {
    expect(applyAutoReview(granted, "ok")).toBe(granted);
  });

  it("a flag in an automation drafts (or skips) and never asks", () => {
    const d = decide(
      descriptorFor("email.send"),
      args("email.send"),
      ctx({ run: automation("do_it", [entry("email.send")]) }),
    );
    expect(applyAutoReview(d, "flag")).toMatchObject({ outcome: "draft", needsOk: true });
    const vault = decide(
      descriptorFor("vault.use"),
      args("vault.use"),
      ctx({ run: automation("do_it", [entry("vault.use")]) }),
    );
    expect(applyAutoReview(vault, "flag")).toMatchObject({ outcome: "deny", needsOk: true });
  });

  it("never upgrades any outcome, for every capability and run kind", () => {
    const decisions: Decision[] = [];
    for (const c of CAPABILITIES) {
      decisions.push(decide(descriptorFor(c), args(c), ctx()));
      for (const mode of MODES) {
        decisions.push(
          decide(descriptorFor(c), args(c), ctx({ run: automation(mode, [entry(c)]) })),
        );
      }
    }
    for (const d of decisions) {
      for (const v of ["ok", "flag"] as const) {
        const r = applyAutoReview(d, v);
        expect(RANK[r.outcome]).toBeLessThanOrEqual(RANK[d.outcome]);
        if (d.unattended) expect(r.outcome).not.toBe("ask");
      }
    }
  });
});
