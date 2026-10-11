import { type Rule, deny } from "../decision.js";
import { UNKNOWN_RELAYS_PER_DAY } from "../tiers.js";
import { actorTier, effectiveActAccess, effectiveDataAccess } from "./tier.js";

/** §1/§4: payments, external deletes, account/auth changes, policy changes and app sends do not exist in v1. */
export const neverClass: Rule = ({ spec }) =>
  spec.matrixDefault === "never" ? deny("never_in_v1") : undefined;

/** A capability keyed on a target (recipients, site, calendar, group) needs that target. */
export const scopeTargetPresent: Rule = ({ spec, scope }) => {
  switch (spec.scopeTarget) {
    case "none":
      return undefined;
    case "recipients":
      return (scope.recipients ?? []).length > 0 ? undefined : deny("scope_invalid");
    case "site":
      return scope.site === undefined ? deny("scope_invalid") : undefined;
    case "calendar":
      return scope.calendar === undefined ? deny("scope_invalid") : undefined;
    case "group":
      return scope.group === undefined ? deny("scope_invalid") : undefined;
  }
};

/**
 * §5a: what the people present may make Rift do. Beyond-tier requests get a polite no and the
 * user is told (decline and tell). "Ask me" is handled later, after once-approvals.
 */
export const tierMayAct: Rule = ({ spec, ctx }) => {
  const access = effectiveActAccess(ctx, spec.capability);
  const notifyOwner = actorTier(ctx) !== "owner";
  if (access === "no") return deny("tier_denied", { notifyOwner });
  if (
    access === "relay_limited" &&
    (ctx.actor.relaysToday ?? UNKNOWN_RELAYS_PER_DAY) >= UNKNOWN_RELAYS_PER_DAY
  ) {
    return deny("unknown_relay_limit", { notifyOwner });
  }
  return undefined;
};

/** §5a: personal data the tool reads or reveals must be visible to everyone present. */
export const tierMaySee: Rule = ({ descriptor, ctx }) => {
  const notifyOwner = actorTier(ctx) !== "owner";
  for (const dataClass of descriptor.dataClasses) {
    const access = effectiveDataAccess(ctx, dataClass);
    if (access === "no") return deny("tier_denied", { notifyOwner });
    if (access === "limited" && ctx.actor.scopedToActor !== true) {
      return deny("tier_needs_scoping", { notifyOwner });
    }
  }
  return undefined;
};

/** ADR-0002, §1: never WhatsApp anyone who has not messaged Rift first. */
export const noWhatsAppFirstContact: Rule = ({ spec, ctx }) =>
  spec.capability === "whatsapp.send" && ctx.recipientsHaveMessagedRift !== true
    ? deny("whatsapp_first_contact")
    : undefined;

/** §1, §4: Rift never posts proactively into a group; only in reply to a mention. */
export const noProactiveGroupPost: Rule = ({ spec, ctx }) =>
  spec.capability === "group.post" && ctx.group?.replyingToMention !== true
    ? deny("group_never_proactive")
    : undefined;
