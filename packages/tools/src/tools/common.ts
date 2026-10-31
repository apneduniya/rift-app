import { type Capability, capabilitySpec, type Mode, type PolicyDescriptor } from "@rift/policy";
import { createHash } from "node:crypto";
import type { ToolContext } from "../context.js";

const ALL: Mode[] = ["do_it", "draft_for_me", "just_tell_me"];

/** Descriptor for tools that read or change only the user's own things (ADR-0010 §1 "auto"). */
export function ownDescriptor<A>(capability: Capability): PolicyDescriptor<A> {
  const effect = capabilitySpec(capability).effect;
  const read = effect === "read";
  return {
    capability,
    effect,
    scope: () => ({}),
    untrustedOutput: false,
    dataClasses: [],
    idempotency: read ? "none" : "natural_key",
    undo: { kind: "none" },
    modes: read || capability === "message.self" ? ALL : ["do_it", "draft_for_me"],
  };
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export const normalise = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** " pay the maid ": whole words, padded so containment stops at word edges. */
const words = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/**
 * Two names for the same thing, as a repeated request words it: "Pay the maid" and "pay the
 * maid.", or "Sports Day" and "Sports Day at Maple Grove". Case, punctuation and spacing don't count.
 */
export function sameThing(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  return x.trim() !== "" && y.trim() !== "" && (x.includes(y) || y.includes(x));
}

export const isGroupTurn = (ctx: ToolContext): boolean => ctx.claims.scope.kind === "group";

export const PRIVATE_ONLY =
  "That only works in the user's private chat with Otie. Suggest they message Otie directly.";
