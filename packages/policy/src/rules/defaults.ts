import { type Rule, ask } from "../decision.js";

/** §1 default matrix row for the capability, when nothing earlier decided. */
export const matrixDefault: Rule = ({ spec }) => {
  switch (spec.matrixDefault) {
    case "auto":
      return { outcome: "auto", reason: "default_auto" };
    case "auto_notify":
      return { outcome: "auto_notify", reason: "default_auto_notify" };
    case "auto_notify_when_enabled":
      // Not enabled yet (no calendar grant matched): ask, offering to turn it on.
      return ask("family_calendar_not_enabled", spec.standingGrants);
    case "ask_first":
      return ask("ask_first", spec.standingGrants);
    case "ask_each":
      return ask("ask_each", spec.standingGrants);
    case "never":
      return { outcome: "deny", reason: "never_in_v1" };
  }
};
