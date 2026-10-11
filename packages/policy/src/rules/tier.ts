import type { Capability } from "../capabilities.js";
import type { DecisionContext } from "../context.js";
import type { DataClass, Tier } from "../tiers.js";
import {
  type Access,
  type ActAccess,
  actAccess,
  dataAccess,
  minAccess,
  minActAccess,
} from "../tiers.js";

/** Only a verified identity keeps its tier; an email or forward claiming to be anyone is Unknown. */
export function actorTier(ctx: DecisionContext): Tier {
  return ctx.actor.verified ? ctx.actor.tier : "unknown";
}

/** Everyone whose rights bound this turn: the actor plus, in a group, everyone present. */
export function presentTiers(ctx: DecisionContext): readonly Tier[] {
  return [actorTier(ctx), ...(ctx.group?.presentTiers ?? [])];
}

/** A group turn runs at the lowest tier present: the intersection of everyone's rights. */
export function effectiveActAccess(ctx: DecisionContext, capability: Capability): ActAccess {
  return presentTiers(ctx).reduce<ActAccess>(
    (acc, t) => minActAccess(acc, actAccess(t, capability)),
    "yes",
  );
}

/** People grants never cover the user's private data (mail, files, memory, vault, settings). */
function widened(ctx: DecisionContext, dataClass: DataClass): boolean {
  if (!ctx.actor.verified || dataClass === "private") return false;
  return (ctx.actor.peopleGrants ?? []).some(
    (g) => g.dataClass === dataClass && ctx.now < g.expiresAt,
  );
}

export function effectiveDataAccess(ctx: DecisionContext, dataClass: DataClass): Access {
  const actor = actorTier(ctx);
  // A people grant widens the actor's own access only, and never beyond the owner's (yes).
  const own: Access = widened(ctx, dataClass) ? "yes" : dataAccess(actor, dataClass);
  return (ctx.group?.presentTiers ?? []).reduce<Access>(
    (acc, t) => minAccess(acc, dataAccess(t, dataClass)),
    own,
  );
}
