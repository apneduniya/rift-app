import type { CapabilitySpec, GrantKind } from "./capabilities.js";
import type { DecisionContext } from "./context.js";
import type { PolicyDescriptor } from "./descriptor.js";
import type { ActionScope } from "./scope.js";

export const OUTCOMES = ["auto", "auto_notify", "ask", "draft", "deny"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Reason codes, one per named rule. Stable: audit events and evals key on them. */
export const REASONS = [
  // hard lines
  "never_in_v1",
  "scope_invalid",
  "tier_denied",
  "tier_needs_scoping",
  "unknown_relay_limit",
  "whatsapp_first_contact",
  "group_never_proactive",
  // consent
  "approved_once",
  "tier_ask_owner",
  "new_recipient",
  "dictated_send",
  "tainted",
  "tainted_url",
  "tainted_typing",
  "tainted_routine",
  "grant",
  "routine_manifest",
  // §1 defaults
  "default_auto",
  "default_auto_notify",
  "family_calendar_not_enabled",
  "ask_first",
  "ask_each",
  "ask_each_strict",
  // §3 unattended
  "just_tell_me_reads_only",
  "out_of_manifest",
  "mode_not_allowed",
  "draft_for_me",
  "first_run_preview",
  // §4
  "auto_review_flagged",
] as const;
export type ReasonCode = (typeof REASONS)[number];

export interface Decision {
  readonly outcome: Outcome;
  readonly reason: ReasonCode;
  /** The grant that allowed it, for the grant-use audit event and idempotency key. */
  readonly grantId?: string;
  /** Standing grant kinds the approval card may offer ("Always OK to …"). Empty = none. */
  readonly offer: readonly GrantKind[];
  /** Listed in the run outcome as "needs your OK" (drafted or skipped in an automation). */
  readonly needsOk: boolean;
  /** Decided for an unattended automation run: never `ask`. */
  readonly unattended: boolean;
  /** The action can be prepared as a ready-to-send draft. */
  readonly draftable: boolean;
  /** Auto-review must run before executing (every outward action that would run). */
  readonly reviewRequired: boolean;
  /** Decline-and-tell: tell the user someone asked beyond their tier (rate limit is the caller's). */
  readonly notifyOwner: boolean;
}

/** What a rule returns: an outcome and reason, plus optional extras. */
export interface Verdict {
  outcome: Outcome;
  reason: ReasonCode;
  grantId?: string;
  offer?: readonly GrantKind[];
  needsOk?: boolean;
  notifyOwner?: boolean;
}

export interface RuleInput {
  readonly descriptor: Omit<PolicyDescriptor, "scope">;
  readonly spec: CapabilitySpec;
  readonly scope: ActionScope;
  readonly ctx: DecisionContext;
}

/** A named rule: returns a verdict to stop, or undefined to fall through. */
export type Rule = (input: RuleInput) => Verdict | undefined;

export const deny = (reason: ReasonCode, extra: Partial<Verdict> = {}): Verdict => ({
  outcome: "deny",
  reason,
  ...extra,
});

export const ask = (reason: ReasonCode, offer: readonly GrantKind[] = []): Verdict => ({
  outcome: "ask",
  reason,
  offer,
});
