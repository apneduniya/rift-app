import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signConnectLink } from "./connect-link.js";
import { PORTAL_ACTION_TTL_MS, signPortalAction, verifyPortalAction } from "./portal-action.js";

const KEY = "k".repeat(32);
const USER = "0190a000-0000-7000-8000-000000000001";
const ID = "0190a000-0000-7000-8000-000000000002";
const NOW = 1_800_000_000_000;

describe("portal action tokens", () => {
  it("round-trips an approval answer and an undo", () => {
    const t = signPortalAction(USER, { op: "approval", approvalId: ID, answer: "yes" }, KEY, NOW);
    expect(verifyPortalAction(t, KEY, NOW)).toEqual({
      op: "approval",
      approvalId: ID,
      answer: "yes",
      userId: USER,
      exp: NOW + PORTAL_ACTION_TTL_MS,
    });
    const u = signPortalAction(USER, { op: "undo", executionId: ID }, KEY, NOW);
    expect(verifyPortalAction(u, KEY, NOW)?.op).toBe("undo");
  });

  it("round-trips a Family Week handover, with ids only", () => {
    const w = signPortalAction(
      USER,
      { op: "week_handover", itemId: ID, toMemberId: USER },
      KEY,
      NOW,
    );
    expect(verifyPortalAction(w, KEY, NOW)).toEqual({
      op: "week_handover",
      itemId: ID,
      toMemberId: USER,
      userId: USER,
      exp: NOW + PORTAL_ACTION_TTL_MS,
    });
    const bad = signPortalAction(
      USER,
      { op: "week_handover", itemId: ID, toMemberId: "Arjun" },
      KEY,
      NOW,
    );
    expect(verifyPortalAction(bad, KEY, NOW)).toBeNull();
  });

  it("round-trips an answer to a Family Week ask, yes or no only", () => {
    const a = signPortalAction(
      USER,
      { op: "week_handover_answer", handoverId: ID, answer: "no" },
      KEY,
      NOW,
    );
    expect(verifyPortalAction(a, KEY, NOW)).toEqual({
      op: "week_handover_answer",
      handoverId: ID,
      answer: "no",
      userId: USER,
      exp: NOW + PORTAL_ACTION_TTL_MS,
    });
    const body = (claims: object) =>
      Buffer.from(JSON.stringify({ ...claims, userId: USER, exp: NOW + 1 })).toString("base64url");
    // Signed but malformed claims are refused too (a key holder can't widen the op).
    for (const claims of [
      { op: "week_handover_answer", handoverId: ID, answer: "maybe" },
      { op: "week_handover_answer", handoverId: "x", answer: "yes" },
    ]) {
      const b = body(claims);
      const sig = createHmac("sha256", KEY).update("portal-action.").update(b).digest();
      expect(verifyPortalAction(`${b}.${sig.toString("base64url")}`, KEY, NOW)).toBeNull();
    }
  });

  it("round-trips making a Family Week item private, one well-formed item only", () => {
    const t = signPortalAction(USER, { op: "week_make_private", itemId: ID }, KEY, NOW);
    expect(verifyPortalAction(t, KEY, NOW)).toEqual({
      op: "week_make_private",
      itemId: ID,
      userId: USER,
      exp: NOW + PORTAL_ACTION_TTL_MS,
    });
    for (const claims of [
      { op: "week_make_private", itemId: "x" },
      { op: "week_make_private" },
      { op: "week_make_private", itemId: 7 },
    ]) {
      const b = Buffer.from(JSON.stringify({ ...claims, userId: USER, exp: NOW + 1 })).toString(
        "base64url",
      );
      const sig = createHmac("sha256", KEY).update("portal-action.").update(b).digest();
      expect(verifyPortalAction(`${b}.${sig.toString("base64url")}`, KEY, NOW)).toBeNull();
    }
  });

  it("refuses expired, forged, tampered and other-purpose tokens", () => {
    const t = signPortalAction(USER, { op: "approval", approvalId: ID, answer: "no" }, KEY, NOW);
    expect(verifyPortalAction(t, KEY, NOW + PORTAL_ACTION_TTL_MS + 1)).toBeNull();
    expect(verifyPortalAction(t, "x".repeat(32), NOW)).toBeNull();
    const [body, sig] = t.split(".");
    const forged = Buffer.from(
      JSON.stringify({ op: "approval", approvalId: ID, answer: "yes", userId: USER, exp: NOW + 1 }),
    ).toString("base64url");
    expect(verifyPortalAction(`${forged}.${sig}`, KEY, NOW)).toBeNull();
    expect(verifyPortalAction(`${body}`, KEY, NOW)).toBeNull();
    // A connect link signed with the same key is not a portal action (domain separation).
    const link = signConnectLink(
      { userId: USER, app: "gmail", conversationId: ID, exp: NOW + 1000 },
      KEY,
    );
    expect(verifyPortalAction(link, KEY, NOW)).toBeNull();
  });

  it("refuses a short key", () => {
    expect(() => signPortalAction(USER, { op: "undo", executionId: ID }, "short", NOW)).toThrow();
  });
});
