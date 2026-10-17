import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import { coveredByApproval, DAY } from "./grants.js";
import { ACCOUNT, MS_TAN, NOW, args, ctx, descriptorFor } from "./test/fixtures.js";

/**
 * "Covered by approval X" (ADR-0010 as built 2026-10-18): the asker's yes to a handover also
 * covers removing that one event from their own calendar once the other person accepts. The
 * derived grant goes through `approvedOnce` like any card's yes and covers nothing else.
 */
const remove = descriptorFor("calendar.delete_own");
const removeArgs = args("calendar.delete_own", { account: ACCOUNT });
const HASH = "hash-of-delete-event-m1";

const covered = (over: Partial<Parameters<typeof coveredByApproval>[0]> = {}) =>
  coveredByApproval({
    approvalId: "appr-1",
    capability: "calendar.delete_own",
    account: ACCOUNT,
    actionHash: HASH,
    createdAt: NOW - 60_000,
    expiresAt: NOW + DAY,
    ...over,
  });

describe("covered by an approval (handover single yes)", () => {
  it("without it, removing an event asks every time", () => {
    const d = decide(remove, removeArgs, ctx({ actionHash: HASH }));
    expect(d.outcome).toBe("ask");
  });

  it("runs exactly the covered removal once, as approved_once naming the derived grant", () => {
    const g = covered();
    expect(g).toMatchObject({ kind: "once", sourceApprovalId: "appr-1", uses: 0 });
    const d = decide(remove, removeArgs, ctx({ actionHash: HASH, grants: [g] }));
    expect(d).toMatchObject({ outcome: "auto", reason: "approved_once", grantId: g.id });
  });

  it("doesn't cover another event (another action hash)", () => {
    const d = decide(remove, removeArgs, ctx({ actionHash: "hash-of-m2", grants: [covered()] }));
    expect(d.outcome).toBe("ask");
  });

  it("doesn't cover the same event on another account", () => {
    const other = args("calendar.delete_own", { account: "other@example.com" });
    const d = decide(remove, other, ctx({ actionHash: HASH, grants: [covered()] }));
    expect(d.outcome).toBe("ask");
  });

  it("doesn't cover a stricter action (removing an event with guests notifies them)", () => {
    const invite = descriptorFor("calendar.invite");
    const withGuests = args("calendar.invite", { account: ACCOUNT, recipients: [MS_TAN] });
    const d = decide(invite, withGuests, ctx({ actionHash: HASH, grants: [covered()] }));
    expect(d.outcome).toBe("ask");
  });

  it("works once: after use, or once expired, it asks again", () => {
    expect(
      decide(remove, removeArgs, ctx({ actionHash: HASH, grants: [covered({ uses: 1 })] })).outcome,
    ).toBe("ask");
    expect(
      decide(remove, removeArgs, ctx({ actionHash: HASH, grants: [covered({ expiresAt: NOW })] }))
        .outcome,
    ).toBe("ask");
  });

  it("never lifts a hard line (an unverified actor is still denied)", () => {
    const d = decide(
      remove,
      removeArgs,
      ctx({
        actionHash: HASH,
        grants: [covered()],
        actor: { tier: "owner", verified: false },
      }),
    );
    expect(d.outcome).toBe("deny");
  });
});
