import { capabilitySpec, type Capability } from "./capabilities.js";
import { STANDING_TTL } from "./grant-expiry.js";
import { DAY } from "./grants.js";

/** §5: offer after this many unedited approvals of the same capability + scope… */
export const LEARN_THRESHOLD = 3;
/** …within this window. */
export const LEARN_WINDOW = 30 * DAY;
/** A declined offer is not repeated for this long. */
export const DECLINE_BACKOFF = 60 * DAY;

/**
 * One answered approval card. `approved` means approved unedited; edits, cancels and undo-sends
 * reset the count.
 */
export interface ApprovalEvent {
  capability: Capability;
  account?: string | undefined;
  /** Normalised recipient (email/contact) or site origin the approval was for. */
  scopeKey: string;
  at: number;
  kind: "approved" | "edited" | "cancelled" | "undo_sent";
}

export interface LearningInput {
  capability: Capability;
  account?: string | undefined;
  scopeKey: string;
  now: number;
  history: readonly ApprovalEvent[];
  /** When the user last declined this offer for this capability + scope, if ever. */
  lastDeclinedAt?: number | undefined;
  newRecipient: boolean;
  tainted: boolean;
  groupTurn: boolean;
  /** A live standing grant already covers this scope. */
  alreadyGranted: boolean;
}

export type LearningReason =
  | "excluded_capability"
  | "new_recipient"
  | "tainted"
  | "group"
  | "already_granted"
  | "declined_recently"
  | "not_enough_approvals"
  | "offer";

export type LearningOffer =
  | { offer: false; reason: Exclude<LearningReason, "offer"> }
  | { offer: true; reason: "offer"; kind: "recipient" | "site"; expiresAt: number };

/** The per-recipient or per-site grant kind a capability can learn, if any. */
function learnableKind(capability: Capability): "recipient" | "site" | undefined {
  const s = capabilitySpec(capability);
  if (s.matrixDefault === "never" || capability === "group.post") return undefined;
  if (s.standingGrants.includes("recipient")) return "recipient";
  if (s.standingGrants.includes("site")) return "site";
  return undefined;
}

/**
 * §5 learning grants: offer, never auto-grant. After 3 unedited approvals of the same capability
 * for the same recipient or site (and account) in 30 days, the next card offers a 90-day grant.
 * Never for new recipients, payments, deletes, groups, tainted runs or never classes; a declined
 * offer is not repeated for 60 days.
 */
export function learningOffer(input: LearningInput): LearningOffer {
  const kind = learnableKind(input.capability);
  if (kind === undefined) return { offer: false, reason: "excluded_capability" };
  if (input.newRecipient) return { offer: false, reason: "new_recipient" };
  if (input.tainted) return { offer: false, reason: "tainted" };
  if (input.groupTurn) return { offer: false, reason: "group" };
  if (input.alreadyGranted) return { offer: false, reason: "already_granted" };
  if (input.lastDeclinedAt !== undefined && input.now - input.lastDeclinedAt < DECLINE_BACKOFF) {
    return { offer: false, reason: "declined_recently" };
  }

  const relevant = input.history
    .filter(
      (e) =>
        e.capability === input.capability &&
        e.account === input.account &&
        e.scopeKey === input.scopeKey &&
        e.at <= input.now &&
        input.now - e.at < LEARN_WINDOW,
    )
    .toSorted((a, b) => a.at - b.at);
  let count = 0;
  for (const e of relevant) count = e.kind === "approved" ? count + 1 : 0;
  if (count < LEARN_THRESHOLD) return { offer: false, reason: "not_enough_approvals" };
  return { offer: true, reason: "offer", kind, expiresAt: input.now + STANDING_TTL };
}
