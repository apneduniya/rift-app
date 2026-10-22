import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A signed request from the portal to the toolhost to act for a signed-in person (ADR-0010 §4
 * "authenticated portal session"; ADR-0019 decision 3: only the toolhost runs app actions). The
 * portal checks the session, then signs exactly which approval, recorded action, Family Week item
 * or ask and what to do; the toolhost loads everything else from the database under that user's
 * RLS and re-checks the policy. Short-lived, and harmless to replay: answers, undos and asks are
 * idempotent (making an item private twice finds it already private).
 * Format: base64url(JSON claims) "." base64url(HMAC-SHA256 over "portal-action." + body).
 */
export type PortalAction =
  | { op: "approval"; approvalId: string; answer: "yes" | "no" }
  | { op: "undo"; executionId: string }
  /** Family Week "Give to …" or, with their own member id, "I'll take it". */
  | { op: "week_handover"; itemId: string; toMemberId: string }
  /** An open Family Week ask waiting for this person's yes ("Take it" / "Not this time"). */
  | { op: "week_handover_answer"; handoverId: string; answer: "yes" | "no" }
  /**
   * "Make private" on a family item on the viewer's own calendar (ADR-0022 amendment,
   * 2026-10-21): it goes back to that calendar's sharing level and open asks for it expire.
   */
  | { op: "week_make_private"; itemId: string };

export type PortalActionClaims = PortalAction & {
  userId: string;
  /** Expiry, Unix ms. */
  exp: number;
};

export const PORTAL_ACTION_TTL_MS = 60_000;

const DOMAIN = "portal-action.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const b64 = (b: Buffer) => b.toString("base64url");
const mac = (body: string, key: string) =>
  createHmac("sha256", key).update(DOMAIN).update(body).digest();

export function signPortalAction(
  userId: string,
  action: PortalAction,
  key: string,
  now: number,
): string {
  if (key.length < 32) throw new Error("portal action key must be at least 32 characters");
  const claims: PortalActionClaims = { ...action, userId, exp: now + PORTAL_ACTION_TTL_MS };
  const body = b64(Buffer.from(JSON.stringify(claims)));
  return `${body}.${b64(mac(body, key))}`;
}

/** The claims if the token is genuine, well-formed and not expired, else null. */
export function verifyPortalAction(
  token: string,
  key: string,
  now: number,
): PortalActionClaims | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = mac(body, key);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { userId, exp, op } = c;
  if (typeof userId !== "string" || !UUID.test(userId)) return null;
  if (typeof exp !== "number" || now > exp) return null;
  if (op === "approval") {
    const { approvalId, answer } = c;
    if (typeof approvalId !== "string" || !UUID.test(approvalId)) return null;
    if (answer !== "yes" && answer !== "no") return null;
    return { op, approvalId, answer, userId, exp };
  }
  if (op === "undo") {
    const { executionId } = c;
    if (typeof executionId !== "string" || !UUID.test(executionId)) return null;
    return { op, executionId, userId, exp };
  }
  if (op === "week_handover") {
    const { itemId, toMemberId } = c;
    if (typeof itemId !== "string" || !UUID.test(itemId)) return null;
    if (typeof toMemberId !== "string" || !UUID.test(toMemberId)) return null;
    return { op, itemId, toMemberId, userId, exp };
  }
  if (op === "week_handover_answer") {
    const { handoverId, answer } = c;
    if (typeof handoverId !== "string" || !UUID.test(handoverId)) return null;
    if (answer !== "yes" && answer !== "no") return null;
    return { op, handoverId, answer, userId, exp };
  }
  if (op === "week_make_private") {
    const { itemId } = c;
    if (typeof itemId !== "string" || !UUID.test(itemId)) return null;
    return { op, itemId, userId, exp };
  }
  return null;
}
