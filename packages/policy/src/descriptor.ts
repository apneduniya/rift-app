import { z } from "zod";
import {
  CapabilitySchema,
  EffectSchema,
  capabilitySpec,
  effectRank,
  reachesOthers,
} from "./capabilities.js";
import type { ScopeExtractor } from "./scope.js";
import { DataClassSchema } from "./tiers.js";

/** Automation modes (ADR-0010 §3). */
export const MODES = ["do_it", "draft_for_me", "just_tell_me"] as const;
export const ModeSchema = z.enum(MODES);
export type Mode = z.infer<typeof ModeSchema>;

export const UndoSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("delay"), seconds: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("compensate"), tool: z.string().min(1) }),
]);
export type Undo = z.infer<typeof UndoSchema>;

/** How the execution key is formed (§4: approval or grant-use id for writes). */
export const IdempotencySchema = z.enum(["none", "approval_or_grant_use", "natural_key"]);
export type Idempotency = z.infer<typeof IdempotencySchema>;

const isFunction = (v: unknown): boolean => typeof v === "function";

export const PolicyDescriptorSchema = z
  .strictObject({
    capability: CapabilitySchema,
    effect: EffectSchema,
    scope: z.custom<ScopeExtractor<never>>(isFunction, "scope must be an extractor function"),
    untrustedOutput: z.boolean(),
    dataClasses: z.array(DataClassSchema),
    idempotency: IdempotencySchema,
    undo: UndoSchema,
    /** Automation modes that may run this tool unattended (§3). */
    modes: z.array(ModeSchema),
    /** Set by vendor hints or a reviewed mapping: ask every time, no standing grants. */
    askEach: z.boolean().optional(),
  })
  .superRefine((d, ctx) => {
    const s = capabilitySpec(d.capability);
    if (effectRank(d.effect) < effectRank(s.effect)) {
      ctx.addIssue({
        code: "custom",
        path: ["effect"],
        message: `effect ${d.effect} is looser than ${d.capability}'s ${s.effect}`,
      });
    }
    if (
      d.effect !== "read" &&
      d.capability !== "message.self" &&
      d.modes.includes("just_tell_me")
    ) {
      ctx.addIssue({ code: "custom", path: ["modes"], message: "just_tell_me is reads only" });
    }
    if (reachesOthers(d.effect) && d.idempotency === "none") {
      ctx.addIssue({
        code: "custom",
        path: ["idempotency"],
        message: "outward tools need an idempotency key",
      });
    }
  });

/** A policy descriptor (§0) for a tool whose validated arguments have type `A`. */
export type PolicyDescriptor<A = unknown> = Omit<
  z.infer<typeof PolicyDescriptorSchema>,
  "scope"
> & { scope: ScopeExtractor<A> };

export class PolicyDescriptorError extends Error {
  override readonly name = "PolicyDescriptorError";
  constructor(
    readonly tool: string,
    readonly issues: readonly string[],
  ) {
    super(`Tool "${tool}" has no valid policy descriptor: ${issues.join("; ")}`);
  }
}

export interface ToolDefinition<A> {
  readonly name: string;
  readonly description: string;
  readonly policy: PolicyDescriptor<A>;
}

/**
 * Rule 1: no descriptor, no tool. Throws {@link PolicyDescriptorError} unless the tool carries a
 * valid descriptor. Accepts `unknown` so JS callers and mapping files are checked at runtime too.
 */
export function defineTool<A, T extends ToolDefinition<A>>(tool: T): Readonly<T> {
  const name = typeof tool.name === "string" && tool.name.length > 0 ? tool.name : "<unnamed>";
  const parsed = PolicyDescriptorSchema.safeParse((tool as { policy?: unknown }).policy);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "policy"}: ${i.message}`);
    throw new PolicyDescriptorError(name, issues);
  }
  return Object.freeze(tool);
}

/**
 * Rule 3: a third-party tool with no reviewed mapping is `apps.write` · outward · ask each · no
 * standing grant · untrusted output. It cannot run unattended.
 */
export function unmappedThirdPartyDescriptor(): PolicyDescriptor<unknown> {
  return {
    capability: "apps.write",
    effect: "outward",
    scope: () => ({}),
    untrustedOutput: true,
    dataClasses: ["private"],
    idempotency: "approval_or_grant_use",
    undo: { kind: "none" },
    modes: [],
    askEach: true,
  };
}
