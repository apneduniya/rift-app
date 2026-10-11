import type { Decision } from "./decision.js";

/** Verdict of the auto-review model (§4): it can flag, never approve. */
export type AutoReviewVerdict = "ok" | "flag";

/**
 * §4 auto-review runs before every outward action that would run, granted or not, and can only
 * downgrade: a flagged `auto`/`auto_notify` becomes `ask` (interactive) or a needs-OK draft or skip
 * (unattended, which never asks). Any other decision is returned unchanged, so a review can never
 * turn `ask`, `draft` or `deny` into something that runs.
 */
export function applyAutoReview(decision: Decision, verdict: AutoReviewVerdict): Decision {
  if (verdict !== "flag") return decision;
  if (decision.outcome !== "auto" && decision.outcome !== "auto_notify") return decision;
  const { grantId: _dropped, ...rest } = decision;
  const base = { ...rest, reason: "auto_review_flagged" as const, reviewRequired: false };
  if (!decision.unattended) return { ...base, outcome: "ask", offer: [], needsOk: false };
  return { ...base, outcome: decision.draftable ? "draft" : "deny", offer: [], needsOk: true };
}
