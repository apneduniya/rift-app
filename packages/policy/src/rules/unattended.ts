import { reachesOthers } from "../capabilities.js";
import type { ReasonCode, RuleInput, Verdict } from "../decision.js";
import { manifestCovers } from "../manifest.js";

/** Drafted if it can be prepared for one tap, otherwise skipped; either way listed as needs-OK. */
function setAside({ descriptor, spec }: RuleInput, reason: ReasonCode): Verdict {
  const draft = spec.draftable && reachesOthers(descriptor.effect);
  return { outcome: draft ? "draft" : "deny", reason, needsOk: true };
}

/**
 * §3 automations never block on a permission. Applied last, to every verdict of an automation
 * run: nothing is asked mid-run; out-of-manifest, out-of-mode or would-ask steps are drafted or
 * skipped and reported; Draft for me drafts everything reaching others; Just tell me only reads
 * (and reports to the user); the first run previews anything that reaches other people.
 */
export function unattended(input: RuleInput, base: Verdict): Verdict {
  const { descriptor, spec, scope, ctx } = input;
  const run = ctx.run;
  if (run.kind !== "automation") return base;
  // A malformed step is skipped and listed, so the run outcome shows it (never dropped silently).
  if (base.outcome === "deny" && base.reason === "scope_invalid") return { ...base, needsOk: true };
  if (base.outcome === "deny") return base;
  // The user approved this exact prepared action (e.g. from a run's needs-OK list).
  if (base.reason === "approved_once") return base;

  const readsOrReports = descriptor.effect === "read" || spec.capability === "message.self";
  if (run.mode === "just_tell_me" && !readsOrReports) {
    return setAside(input, "just_tell_me_reads_only");
  }
  const outward = reachesOthers(descriptor.effect);
  if (outward && run.mode === "draft_for_me") return setAside(input, "draft_for_me");
  if (!descriptor.modes.includes(run.mode)) return setAside(input, "mode_not_allowed");
  if (!manifestCovers(run.manifest, spec.capability, scope)) {
    return setAside(input, "out_of_manifest");
  }
  if (outward && run.preview) return setAside(input, "first_run_preview");
  if (base.outcome === "ask") return setAside(input, base.reason);
  return base;
}
