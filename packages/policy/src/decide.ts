import { capabilitySpec, reachesOthers } from "./capabilities.js";
import { DecisionContextSchema, type DecisionContext } from "./context.js";
import type { Decision, Rule, RuleInput, Verdict } from "./decision.js";
import { PolicyDescriptorSchema, type PolicyDescriptor } from "./descriptor.js";
import {
  approvedOnce,
  dictatedSend,
  grantOrManifest,
  newEmailRecipientAsks,
  strictAskEach,
  taintDisablesGrants,
  taintedUngroundedTyping,
  taintedStandingInstructions,
  taintedUngroundedUrl,
  tierAskOwner,
} from "./rules/consent.js";
import { matrixDefault } from "./rules/defaults.js";
import {
  neverClass,
  noProactiveGroupPost,
  noWhatsAppFirstContact,
  scopeTargetPresent,
  tierMayAct,
  tierMaySee,
} from "./rules/hard-lines.js";
import { unattended } from "./rules/unattended.js";
import { extractScope } from "./scope.js";

/**
 * Rules in order; the first verdict wins. Hard lines first, then consent, then the §1 default.
 * The unattended transform (§3) is applied to whatever this produces.
 */
export const RULES: readonly (readonly [string, Rule])[] = [
  ["neverClass", neverClass],
  ["scopeTargetPresent", scopeTargetPresent],
  ["tierMayAct", tierMayAct],
  ["tierMaySee", tierMaySee],
  ["noWhatsAppFirstContact", noWhatsAppFirstContact],
  ["noProactiveGroupPost", noProactiveGroupPost],
  ["approvedOnce", approvedOnce],
  ["tierAskOwner", tierAskOwner],
  ["newEmailRecipientAsks", newEmailRecipientAsks],
  ["dictatedSend", dictatedSend],
  ["taintDisablesGrants", taintDisablesGrants],
  ["taintedUngroundedUrl", taintedUngroundedUrl],
  ["taintedUngroundedTyping", taintedUngroundedTyping],
  ["taintedStandingInstructions", taintedStandingInstructions],
  ["strictAskEach", strictAskEach],
  ["grantOrManifest", grantOrManifest],
  ["matrixDefault", matrixDefault],
];

const FAIL_CLOSED: Decision = {
  outcome: "deny",
  reason: "scope_invalid",
  offer: [],
  needsOk: false,
  unattended: false,
  draftable: false,
  reviewRequired: false,
  notifyOwner: false,
};

function finalise(input: RuleInput, v: Verdict): Decision {
  const isUnattended = input.ctx.run.kind === "automation";
  const runs = v.outcome === "auto" || v.outcome === "auto_notify";
  const offer =
    v.outcome === "ask" ? (v.offer ?? []).filter((k) => k !== "once" && k !== "routine") : [];
  return {
    outcome: v.outcome,
    reason: v.reason,
    ...(v.grantId === undefined ? {} : { grantId: v.grantId }),
    offer,
    needsOk: v.needsOk ?? false,
    unattended: isUnattended,
    draftable: input.spec.draftable && reachesOthers(input.descriptor.effect),
    reviewRequired: runs && reachesOthers(input.descriptor.effect),
    notifyOwner: v.notifyOwner ?? false,
  };
}

/**
 * The single policy decision (ADR-0010 §0 rule 5). Pure: reads only the descriptor, the scope
 * extracted from the validated arguments, and the context. Never branches on tool names.
 * Invalid descriptors, contexts or scopes fail closed (deny).
 */
export function decide<A>(
  descriptor: PolicyDescriptor<A>,
  args: A,
  context: DecisionContext,
): Decision {
  if (!PolicyDescriptorSchema.safeParse(descriptor).success) return FAIL_CLOSED;
  const parsedCtx = DecisionContextSchema.safeParse(context);
  if (!parsedCtx.success) return FAIL_CLOSED;
  const extracted = extractScope(descriptor.scope, args);
  if (!extracted.ok) {
    // In an automation the skipped step is listed in the run outcome (§3), not dropped silently.
    const isUnattended = parsedCtx.data.run.kind === "automation";
    return { ...FAIL_CLOSED, unattended: isUnattended, needsOk: isUnattended };
  }

  const input: RuleInput = {
    descriptor,
    spec: capabilitySpec(descriptor.capability),
    scope: extracted.scope,
    ctx: parsedCtx.data,
  };
  for (const [, rule] of RULES) {
    const verdict = rule(input);
    if (verdict !== undefined) return finalise(input, unattended(input, verdict));
  }
  // Unreachable: matrixDefault always decides. Fail closed anyway.
  return FAIL_CLOSED;
}
