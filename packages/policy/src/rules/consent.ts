import { effectRank, reachesOthers, type GrantKind } from "../capabilities.js";
import { type Rule, type RuleInput, ask } from "../decision.js";
import { findMatchingGrant, type GrantQuery } from "../grants.js";
import { manifestCovers } from "../manifest.js";
import { actorTier, effectiveActAccess } from "./tier.js";

function grantQuery({ spec, scope, ctx }: RuleInput): GrantQuery {
  const run = ctx.run;
  return {
    capability: spec.capability,
    scope,
    now: ctx.now,
    chatId: run.kind === "interactive" ? run.chatId : undefined,
    taskId: run.taskId,
    routineId: run.kind === "automation" ? run.routineId : undefined,
    routineVersion: run.kind === "automation" ? run.routineVersion : undefined,
    actionHash: ctx.actionHash,
  };
}

/**
 * §4 consent by code: a YES from the verified user, bound to the hash of this exact action, runs
 * it once. Comes after the hard lines (a once-grant on a never class still denies).
 */
export const approvedOnce: Rule = (input) => {
  if (input.ctx.actionHash === undefined) return undefined;
  const g = findMatchingGrant(input.ctx.grants, grantQuery(input), new Set<GrantKind>(["once"]));
  return g === undefined ? undefined : { outcome: "auto", reason: "approved_once", grantId: g.id };
};

/** §5a "ask me": household adults and relatives may ask Rift to commit, but the user decides. */
export const tierAskOwner: Rule = ({ spec, ctx }) =>
  effectiveActAccess(ctx, spec.capability) === "ask_owner" ? ask("tier_ask_owner") : undefined;

/** §1, §4: email to a new recipient asks every time, with no standing grant offered. */
export const newEmailRecipientAsks: Rule = ({ spec, ctx }) =>
  spec.capability === "email.send" && ctx.newRecipient !== false ? ask("new_recipient") : undefined;

/**
 * §1 dictated send: the code check passed (recipient and full body verbatim in this verified,
 * untainted turn, outside a group) and the recipient is known: send with the undo delay.
 */
export const dictatedSend: Rule = ({ descriptor, spec, ctx }) => {
  const ok =
    spec.capability === "email.send" &&
    ctx.dictated === true &&
    ctx.newRecipient === false &&
    !ctx.taint.tainted &&
    ctx.run.kind === "interactive" &&
    ctx.group === undefined &&
    actorTier(ctx) === "owner" &&
    descriptor.askEach !== true;
  return ok ? { outcome: "auto_notify", reason: "dictated_send" } : undefined;
};

/**
 * §4 taint: with untrusted content in the run, standing grants for outward tools do not apply.
 * Exception (§3 typed slots): an automation whose untrusted input only filled typed slots keeps
 * its routine grant (checked in {@link grantOrManifest}).
 */
export const taintDisablesGrants: Rule = ({ descriptor, ctx }) => {
  if (!ctx.taint.tainted || !reachesOthers(descriptor.effect)) return undefined;
  if (ctx.run.kind === "automation" && ctx.taint.typedSlotsOnly) return undefined;
  return ask("tainted");
};

/**
 * §4 taint, for links (OT-009): opening a URL is a request to whoever runs that server, carrying
 * whatever the URL holds. With untrusted content in the run, a URL the person didn't send and this
 * turn's search didn't return could be one an injection built to carry family data out. Ask.
 */
export const taintedUngroundedUrl: Rule = ({ ctx }) =>
  ctx.taint.tainted && ctx.urlGrounded === false ? ask("tainted_url") : undefined;

/**
 * §4 taint, for typing into a page (#41): text typed into an open page reaches that page's own
 * scripts, which can send it to any server before anything is submitted. With untrusted content
 * in the run, text that isn't the person's own words this turn could be family data an injection
 * asked for. Ask, showing the exact text and the site.
 */
export const taintedUngroundedTyping: Rule = ({ ctx }) =>
  ctx.taint.tainted && ctx.typedGrounded === false ? ask("tainted_typing") : undefined;

/**
 * §4 taint, for routines (OT-010): a routine's instructions are followed in Otie's own voice on
 * every run, with no card. With untrusted content in the run, creating or changing one could be
 * an injection planting a standing "remind them to pay this account". Ask, with no "Always".
 */
export const taintedStandingInstructions: Rule = ({ ctx }) =>
  ctx.taint.tainted && ctx.standingInstructions === true ? ask("tainted_routine") : undefined;

/** Vendor hints or an unmapped tool: ask every time, never a standing grant. */
export const strictAskEach: Rule = ({ descriptor, spec }) =>
  descriptor.askEach === true || effectRank(descriptor.effect) > effectRank(spec.effect)
    ? ask("ask_each_strict")
    : undefined;

/** §2/§3: a live standing grant or the automation's manifest (its routine grant) covers it. */
export const grantOrManifest: Rule = (input) => {
  const { descriptor, spec, scope, ctx } = input;
  if (!reachesOthers(descriptor.effect)) return undefined;
  const run = ctx.run;
  if (run.kind === "automation" && manifestCovers(run.manifest, spec.capability, scope)) {
    return { outcome: "auto_notify", reason: "routine_manifest" };
  }
  // Under taint only routine-bound grants survive (typed slots, automation only).
  const kinds = new Set<GrantKind>(
    ctx.taint.tainted ? ["routine"] : spec.standingGrants.filter((k) => k !== "once"),
  );
  const g = findMatchingGrant(ctx.grants, grantQuery(input), kinds);
  return g === undefined ? undefined : { outcome: "auto_notify", reason: "grant", grantId: g.id };
};
