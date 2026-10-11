import type { Capability } from "./capabilities.js";
import type { ManifestEntry } from "./context.js";
import { contentBoundsHold, targetCovers } from "./grants.js";
import type { ActionScope } from "./scope.js";

/**
 * Whether an automation's approved capability manifest (§3) covers this step: same capability,
 * same account, target inside the fixed recipients/sites/calendars/groups, template respected.
 */
export function manifestCovers(
  manifest: readonly ManifestEntry[],
  capability: Capability,
  scope: ActionScope,
): boolean {
  return manifest.some(
    (e) =>
      e.capability === capability &&
      (scope.account === undefined || e.account === scope.account) &&
      targetCovers(capability, "routine", e.target, scope) &&
      contentBoundsHold(e.contentBounds, scope),
  );
}
