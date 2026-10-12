/**
 * Reply-first (ADR-0002 §3, AGENTS.md hard rule): Rift may message a WhatsApp identity only if
 * that identity has messaged Rift first, and may post in a group only after a member who is a Rift
 * user confirmed it privately. Nothing in the codebase sends without passing this check.
 */
export interface ReplyFirstFacts {
  /** The identity has sent at least one message to this Rift number. */
  hasMessagedRift: boolean;
  /** The user has blocked Rift or sent STOP. */
  optedOut: boolean;
}

export interface GroupFacts {
  /** The member who added Rift confirmed in their 1:1 chat (ADR-0002 §7). */
  confirmedByAdder: boolean;
  /** Rift has left or been removed. */
  left: boolean;
}

export type SendDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | "never_messaged"
        | "opted_out"
        | "group_unconfirmed"
        | "group_left"
        | "group_proactive"
        /** Allowlist mode (personal test number): the target is not on the allowlist. */
        | "not_allowlisted";
    };

export function mayMessage(facts: ReplyFirstFacts): SendDecision {
  if (facts.optedOut) return { allowed: false, reason: "opted_out" };
  if (!facts.hasMessagedRift) return { allowed: false, reason: "never_messaged" };
  return { allowed: true };
}

/** Group posts are replies to a mention only; never proactive in v1 (ADR-0002 §7). */
export function mayPostInGroup(facts: GroupFacts, inReplyToMention: boolean): SendDecision {
  if (facts.left) return { allowed: false, reason: "group_left" };
  if (!facts.confirmedByAdder) return { allowed: false, reason: "group_unconfirmed" };
  if (!inReplyToMention) return { allowed: false, reason: "group_proactive" };
  return { allowed: true };
}
