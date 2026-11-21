import {
  type DecisionContext,
  decide,
  defineTool,
  effectRank,
  type GrantKind,
  type PolicyDescriptor,
  reachesOthers,
  type ToolDefinition,
} from "@rift/policy";
import type { z } from "zod";
import { recordAuto } from "./actions.js";
import { requestApproval } from "./approvals.js";
import { browserAuto } from "./browse/review.js";
import { fail, type ToolContext, type ToolResult } from "./context.js";
import { actionHash, decisionContext } from "./policy-context.js";
import { loadStandingGrants, useStandingGrant } from "./standing-grants.js";

/**
 * What the agent is told when the policy says no. A reason it has to pass on gets plain words, so
 * the user hears the real reason (OT-006: "hasn't messaged Otie" only when that is why). The plain
 * sentence comes first and stands alone: the portal (toolhost `plain`) shows a person only the
 * sentences with no snake_case word that don't start "Tell the user".
 */
export function notAllowed(reason: string): ToolResult {
  if (reason === "whatsapp_first_contact")
    return fail(
      "They haven't messaged Otie yet, and Otie only messages people who have, so nothing was done. Not allowed (whatsapp_first_contact). Tell the user that, and that it works once they've sent Otie a message.",
    );
  return fail(`Not allowed (${reason}). Tell the user you can't do this.`);
}

export { actionHash } from "./policy-context.js";

/** What `prepare` hands to the policy, the approval card and `run`. */
export type Prepared<P> =
  | { ok: true; args: P }
  | {
      ok: false;
      error: string;
      /**
       * The error carries outside text (a provider's error, a title, a name). For a tool with
       * untrusted output it taints the turn. `false` only for messages our code wrote in full;
       * left out, it counts as outside text (ADR-0010 as built).
       */
      outside?: boolean;
    };

/** A failure our code wrote in full, with nothing from outside in it: it doesn't taint. */
export const ownError = (error: string) => ({ ok: false as const, error, outside: false });

/** A Rift tool: schema, policy descriptor (ADR-0010 §0) and implementation. */
export interface RiftTool<S extends z.ZodType = z.ZodType, P = z.infer<S>> {
  name: string;
  description: string;
  input: S;
  /**
   * Runs after validation and before the policy decision, and changes nothing: resolves which
   * account to use and looks up facts the policy needs that the model can't be trusted to state
   * (an event's guests). Without it the tool sees its validated input.
   */
  prepare?(ctx: ToolContext, args: z.infer<S>): Promise<Prepared<P>>;
  policy: PolicyDescriptor<P>;
  /**
   * A stricter descriptor for some arguments (e.g. a calendar change that notifies guests is
   * `calendar.invite`, not `calendar.write_own`). Chosen by code from the prepared arguments.
   */
  stricter?: { when(args: P): boolean; policy: PolicyDescriptor<P> };
  /**
   * The approval card, rendered by code from the exact prepared arguments, never by the model
   * (ADR-0010 §4). Required for tools that can reach other people. `own`: the text or link is the
   * person's own words this turn (a browser auto mode card), so the card mustn't say it isn't.
   */
  card?(args: P, from?: { own: boolean }): string;
  /**
   * Writes worth listing on the person's Home ("what Otie did"): one line rendered by code, and
   * the inverse call that undoes it, if there is one (ADR-0010 §0 `undo: compensate`). Without
   * this, an automatic write is not recorded.
   */
  record?: {
    /** `data` is the run's result; absent when there is none yet. */
    summary(args: P, data?: unknown): string;
    undo?(args: P, data: unknown): UndoCall | null;
  };
  /**
   * Facts the policy needs, established by code in `prepare` (never by the model): e.g. that
   * every WhatsApp recipient has messaged Otie first (ADR-0002).
   */
  facts?(
    args: P,
    ctx: ToolContext,
  ): Pick<
    DecisionContext,
    "recipientsHaveMessagedRift" | "urlGrounded" | "typedGrounded" | "standingInstructions"
  >;
  /**
   * Standing grant kinds this tool honours and offers on its card (e.g. `site` for "Always for
   * this site", ADR-0017). Only these are loaded from `app.grants`; tools without it see none.
   */
  standingGrants?: readonly GrantKind[];
  /**
   * For tools whose results carry outside content only sometimes (text saved in a tainted turn):
   * says, from the result's data, whether this one does. `runTool` then marks the turn tainted
   * before the result is returned, and flags it for fencing (ADR-0010 as built, session taint).
   * Tools whose results always may carry it declare `untrustedOutput` on the descriptor instead.
   */
  untrustedResult?(data: unknown): boolean;
  run(ctx: ToolContext, args: P): Promise<ToolResult>;
}

/** A tool call that reverses a recorded action; run later through the policy like any call. */
export interface UndoCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface CallOptions {
  /** Record an automatic write on Home (default true; false for an undo itself). */
  record?: boolean;
  /**
   * What to do when the action needs the user's OK: send a card in their chat (default), or
   * refuse (the portal, which can't show one).
   */
  onAsk?: "card" | "refuse";
}

/**
 * Refuses tools without a valid descriptor (rule 1: no descriptor, no tool), a `stricter`
 * descriptor that is looser, or an outward tool without an approval card.
 */
export function riftTool<S extends z.ZodType>(
  tool: RiftTool<S, z.infer<S>> & { prepare?: undefined },
): RiftTool<S, z.infer<S>>;
export function riftTool<S extends z.ZodType, P>(
  tool: RiftTool<S, P> & { prepare: NonNullable<RiftTool<S, P>["prepare"]> },
): RiftTool<S, P>;
export function riftTool<S extends z.ZodType, P>(tool: RiftTool<S, P>): RiftTool<S, P> {
  const descriptors = [tool.policy, ...(tool.stricter ? [tool.stricter.policy] : [])];
  for (const policy of descriptors)
    defineTool<P, ToolDefinition<P>>({ name: tool.name, description: tool.description, policy });
  if (tool.stricter && effectRank(tool.stricter.policy.effect) < effectRank(tool.policy.effect))
    throw new Error(`Tool "${tool.name}": its stricter descriptor is looser than its default`);
  if (descriptors.some((d) => reachesOthers(d.effect)) && !tool.card)
    throw new Error(`Tool "${tool.name}" reaches other people but has no approval card`);
  return tool;
}

/** The descriptor that applies to these prepared arguments. */
export function descriptorFor<P>(tool: RiftTool<z.ZodType, P>, args: P): PolicyDescriptor<P> {
  return tool.stricter?.when(args) ? tool.stricter.policy : tool.policy;
}

/** The only tool a school mail run may call (ADR-0024). */
export const SCHOOL_MAIL_TOOL = "school_mail_items";

/** The only tool a mail alert run may call (ADR-0034). */
export const MAIL_ALERT_TOOL = "mail_alert";

/** Tools that talk to the user in the chat; routine runs use routine_report instead. */
export const CHAT_ONLY: ReadonlySet<string> = new Set(["send_to_user", "react_to_message"]);

/** The one tool a profile scan run may call, and only it (ADR-0023). */
export const PROFILE_REPORT = "profile_report";

/** The tool's result may carry outside content: its descriptor declares `untrustedOutput`. */
export function hasUntrustedOutput<P>(tool: RiftTool<z.ZodType, P>, args: P): boolean {
  return tool.policy.untrustedOutput || descriptorFor(tool, args).untrustedOutput;
}

/**
 * The one way a tool's `run` is called (`callTool`, an approved card, a covered follow-up). For a
 * tool with untrusted output (ADR-0010 §4) it first marks the turn tainted, durably, so every
 * later call in the turn is tainted however the turn goes on (sticky taint), and flags the result
 * so the toolhost fences it. Marked before running, whatever the outcome: an error can carry
 * outside text too, and if the mark can't be stored nothing is read.
 */
export async function runTool<P>(
  tool: RiftTool<z.ZodType, P>,
  ctx: ToolContext,
  args: P,
): Promise<ToolResult> {
  if (hasUntrustedOutput(tool, args)) {
    await ctx.markTainted?.();
    const result = await tool.run(ctx, args);
    return { ...result, untrusted: true };
  }
  const result = await tool.run(ctx, args);
  if (!result.ok || !tool.untrustedResult?.(result.data)) return result;
  // Marked before the result leaves: if the mark can't be stored, the result is not returned.
  await ctx.markTainted?.();
  return { ...result, untrusted: true };
}

/** Keeps the `untrusted` flag of an inner result on the result that wraps it. */
export const keepUntrusted = (inner: ToolResult, outer: ToolResult): ToolResult =>
  inner.untrusted ? { ...outer, untrusted: true } : outer;

/** Validates and prepares the arguments of a call, or says what was wrong. */
export async function prepareCall(
  tool: RiftTool,
  rawArgs: unknown,
  ctx: ToolContext,
): Promise<Prepared<unknown>> {
  const parsed = tool.input.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid arguments for ${tool.name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}`,
    };
  }
  if (!tool.prepare) return { ok: true, args: parsed.data };
  const prepared = await tool.prepare(ctx, parsed.data);
  // A tool with untrusted output may look things up in `prepare` (a Teams chat's members, an
  // event's title and guests). A failure goes back to the model, so it taints the turn unless
  // the tool says the message is entirely its own (`outside: false`).
  if (!prepared.ok && prepared.outside !== false && tool.policy.untrustedOutput)
    await ctx.markTainted?.();
  return prepared;
}

/**
 * Validates arguments, asks the policy engine, and runs the tool only if the decision allows it.
 * Every tool call goes through here, from the box (MCP) and from Rift's own model alike. An
 * action that needs the user's OK becomes an approval card in their private chat.
 */
export async function callTool(
  tools: ReadonlyMap<string, RiftTool>,
  name: string,
  rawArgs: unknown,
  context: ToolContext,
  opts: CallOptions = {},
): Promise<ToolResult> {
  const tool = tools.get(name);
  if (!tool) return fail(`Unknown tool "${name}".`);
  // An approval id is only ever set by `executeApproval` for the action it approved.
  const { approvalId: _approval, ...base } = context;
  const ctx: ToolContext = { ...base, tools };
  // A school mail run reads untrusted email: it may file School items and nothing else, whatever
  // the model asks for (ADR-0024). Nothing else may file from mail.
  if ((ctx.claims.run.kind === "school_mail") !== (name === SCHOOL_MAIL_TOOL))
    return fail(
      name === SCHOOL_MAIL_TOOL
        ? "school_mail_items is only for school mail runs."
        : `Only ${SCHOOL_MAIL_TOOL} can be used while reading school mail.`,
    );
  // A mail alert run (ADR-0034) likewise: it files alerts, and nothing else files them.
  if ((ctx.claims.run.kind === "mail_alerts") !== (name === MAIL_ALERT_TOOL))
    return fail(
      name === MAIL_ALERT_TOOL
        ? "mail_alert is only for mail alert runs."
        : `Only ${MAIL_ALERT_TOOL} can be used while reading mail for alerts.`,
    );
  // Routine runs speak only through routine_report and the notification gate (updates-and-pages §3.4).
  // A profile scan (ADR-0023) reads untrusted mail with no outward tools: only its report.
  const scan = ctx.claims.run.kind === "profile_scan";
  if (scan !== (name === PROFILE_REPORT))
    return fail(
      scan
        ? "A profile scan can only call profile_report."
        : "profile_report is only for profile scans.",
    );
  const automation = ctx.claims.run.kind === "automation";
  if (automation && CHAT_ONLY.has(name))
    return fail("Routines can't message the user directly. Use routine_report.");
  if (!automation && name === "routine_report")
    return fail("routine_report is only for routine runs. Use send_to_user.");
  const prepared = await prepareCall(tool, rawArgs, ctx);
  if (!prepared.ok) return fail(prepared.error);
  const args = prepared.args;
  const descriptor = descriptorFor(tool, args);
  const hash = actionHash(name, args);
  const standing = tool.standingGrants ?? [];
  const grants = await loadStandingGrants(ctx, descriptor.capability, standing);
  const facts = tool.facts?.(args, ctx);
  const decision = decide(descriptor, args, { ...decisionContext(ctx, hash, grants), ...facts });
  if (decision.outcome === "deny") return notAllowed(decision.reason);
  // Browser auto mode (ADR-0036): code's hard rules, task sites and the reviewer decide a browser
  // step's card. Only with BROWSER_AUTO (`ctx.reviewer`); null leaves the decision as it was.
  const auto = await browserAuto(ctx, {
    tool: name,
    args,
    outcome: decision.outcome,
    reason: decision.reason,
    hash,
    ...(facts?.typedGrounded !== undefined ? { grounded: facts.typedGrounded } : {}),
    ...(facts?.urlGrounded !== undefined ? { urlGrounded: facts.urlGrounded } : {}),
  });
  const asks = auto === "card" || (auto === null && decision.outcome === "ask");
  // An auto mode card never offers a standing grant (§5).
  const offer = auto ? [] : decision.offer.filter((k) => standing.includes(k));
  if (asks && opts.onAsk === "refuse")
    return fail("This needs the user's OK in their chat with Otie.");
  if (asks && tool.card)
    return requestApproval(ctx, {
      tool: name,
      capability: descriptor.capability,
      hash,
      input: rawArgs,
      card: tool.card(args, {
        // The person's own: typed from their words, or a link in their message (not a search
        // result, which `urlGrounded` also trusts), so the card doesn't say it came from elsewhere.
        own:
          auto === "card" &&
          (facts?.typedGrounded === true ||
            tool.facts?.(args, { ...ctx, searchedUrls: new Set() })?.urlGrounded === true),
      }),
      offer,
      quotesOutside: hasUntrustedOutput(tool, args),
    });
  if (asks || decision.outcome === "draft") {
    return fail(
      `This needs the user's OK first (${auto ? "browser_auto" : decision.reason}). Ask them in plain words before trying again.`,
    );
  }
  const result = await runTool(tool, ctx, args);
  const grant = decision.grantId ? grants.find((g) => g.id === decision.grantId) : undefined;
  if (result.ok && grant) await useStandingGrant(ctx, grant.id).catch(() => undefined);
  if (result.ok && tool.record && opts.record !== false) {
    // The action already happened: a failed record must not turn it into an error the model
    // would retry (a second event). Home then just doesn't list it.
    await recordAuto(ctx, {
      tool,
      name,
      args,
      hash,
      capability: descriptor.capability,
      result,
    }).catch(() => undefined);
  }
  return result;
}

export function toolMap(tools: readonly RiftTool[]): ReadonlyMap<string, RiftTool> {
  return new Map(tools.map((t) => [t.name, t]));
}
