import { z } from "zod";
import { effectRank, reachesOthers, type Effect } from "./capabilities.js";
import type { PolicyDescriptor } from "./descriptor.js";

/**
 * Vendor annotations (MCP tool annotations, Composio action metadata mapped to the same names).
 * The MCP spec says annotations are untrusted, so they can only make a descriptor stricter.
 */
export const VendorHintsSchema = z.object({
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});
export type VendorHints = z.infer<typeof VendorHintsSchema>;

function stricter(a: Effect, b: Effect): Effect {
  return effectRank(a) >= effectRank(b) ? a : b;
}

/**
 * Applies vendor hints to a reviewed descriptor. Never loosens anything:
 * - `readOnlyHint: true` and `idempotentHint: true` are ignored (they could only loosen);
 * - `readOnlyHint: false` (or `destructiveHint: true` without `readOnlyHint: true`) on a tool
 *   mapped as read/internal/to-self turns it into `apps.write` · outward · ask each;
 * - `destructiveHint: true` on an outward tool makes it irreversible · ask each · no undo ·
 *   not unattended (even if `readOnlyHint` is also true: contradictions resolve strict);
 * - `openWorldHint: true` marks output untrusted.
 */
export function tightenWithVendorHints<A>(
  descriptor: PolicyDescriptor<A>,
  hints: VendorHints,
): PolicyDescriptor<A> {
  const parsed = VendorHintsSchema.safeParse(hints);
  const h: VendorHints = parsed.success
    ? parsed.data
    : { readOnlyHint: false, destructiveHint: true };
  let next: PolicyDescriptor<A> = { ...descriptor };

  const claimsWrite =
    h.readOnlyHint === false || (h.destructiveHint === true && h.readOnlyHint !== true);
  if (claimsWrite && !reachesOthers(next.effect)) {
    next = {
      ...next,
      capability: "apps.write",
      effect: "outward",
      idempotency: next.idempotency === "none" ? "approval_or_grant_use" : next.idempotency,
      modes: [],
      askEach: true,
    };
  }
  if (h.destructiveHint === true && reachesOthers(next.effect)) {
    next = {
      ...next,
      effect: stricter(next.effect, "irreversible"),
      undo: { kind: "none" },
      modes: [],
      askEach: true,
    };
  }
  if (h.openWorldHint === true) next = { ...next, untrustedOutput: true };
  return next;
}
