import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import { coveredByApproval, DAY } from "./grants.js";
import { ACCOUNT, MS_TAN, NOW, args, ctx, descriptorFor } from "./test/fixtures.js";

/**
 * "Covered by approval X" (ADR-0010 as built 2026-10-18): the calendar owner's one yes covers
 * removing that one event from their own calendar once the handover is accepted. The yes is either
 * the asker's approval of a handover they asked for (their own event), or the owner's "Give it"
 * answer to someone's "I'll take it", recorded as an approval answered in chat. Either way the
 * derived grant goes through `approvedOnce` like any card's yes and covers nothing else.
 */
const remove = descriptorFor("calendar.delete_own");
const removeArgs = args("calendar.delete_own", { account: ACCOUNT });
const HASH = "hash-of-delete-event-m1";

const SOURCES = [
  { yes: "the asker's approval of their own handover", approvalId: "appr-ask-1" },
  { yes: "the owner's recorded “Give it” answer", approvalId: "appr-answer-1" },
] as const;

describe.each(SOURCES)("covered by $yes", ({ approvalId }) => {
  const covered = (over: Partial<Parameters<typeof coveredByApproval>[0]> = {}) =>
    coveredByApproval({
      approvalId,
      capability: "calendar.delete_own",
      account: ACCOUNT,
      actionHash: HASH,
      createdAt: NOW - 60_000,
      expiresAt: NOW + DAY,
      ...over,
    });

  it("without it, removing an event asks every time", () => {
    const d = decide(remove, removeArgs, ctx({ actionHash: HASH }));
    expect(d.outcome).toBe("ask");
  });

  it("runs exactly the covered removal once, as approved_once naming the derived grant", () => {
    const g = covered();
    expect(g).toMatchObject({ kind: "once", sourceApprovalId: approvalId, uses: 0 });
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

  it("doesn't cover the event once it has guests, even for the same hash", () => {
    const withGuests = args("calendar.delete_own", { account: ACCOUNT, recipients: [MS_TAN] });
    expect(decide(remove, withGuests, ctx({ actionHash: HASH, grants: [covered()] })).outcome).toBe(
      "ask",
    );
    expect(
      decide(remove, withGuests, ctx({ actionHash: `${HASH}-with-guests`, grants: [covered()] }))
        .outcome,
    ).toBe("ask");
  });

  it("doesn't cover a stricter action (removing an event with guests notifies them)", () => {
    const invite = descriptorFor("calendar.invite");
    const withGuests = args("calendar.invite", { account: ACCOUNT, recipients: [MS_TAN] });
    const d = decide(invite, withGuests, ctx({ actionHash: HASH, grants: [covered()] }));
    expect(d.outcome).toBe("ask");
  });

  it("works once: after use, or once expired, it asks again (no reuse)", () => {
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
