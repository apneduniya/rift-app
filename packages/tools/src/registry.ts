import { createHash } from "node:crypto";
import {
  type DecisionContext,
  decide,
  defineTool,
  type PolicyDescriptor,
  type ToolDefinition,
} from "@rift/policy";
import type { z } from "zod";
import { fail, type ToolContext, type ToolResult } from "./context.js";

/** A Rift tool: schema, policy descriptor (ADR-0010 §0) and implementation. */
export interface RiftTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  policy: PolicyDescriptor<z.infer<S>>;
  run(ctx: ToolContext, args: z.infer<S>): Promise<ToolResult>;
}

/** Refuses tools without a valid descriptor (rule 1: no descriptor, no tool). */
export function riftTool<S extends z.ZodType>(tool: RiftTool<S>): RiftTool<S> {
  defineTool<z.infer<S>, ToolDefinition<z.infer<S>>>({
    name: tool.name,
    description: tool.description,
    policy: tool.policy,
  });
  return tool;
}

export function actionHash(tool: string, args: unknown): string {
  return createHash("sha256")
    .update(`${tool}\n${JSON.stringify(args)}`)
    .digest("hex");
}

/** The decision context for a turn. Grants and tiers for others come with later tools. */
function decisionContext(ctx: ToolContext, hash: string): DecisionContext {
  const run: DecisionContext["run"] =
    ctx.claims.run.kind === "interactive"
      ? { kind: "interactive", chatId: ctx.claims.conversationId }
      : {
          kind: "automation",
          mode: ctx.claims.run.mode,
          routineId: ctx.claims.run.routineId,
          routineVersion: 0,
          manifest: [],
          preview: false,
        };
  return {
    now: ctx.now.getTime(),
    actor: { tier: "owner", verified: true },
    run,
    taint: { tainted: ctx.claims.tainted, typedSlotsOnly: false },
    actionHash: hash,
    grants: [],
  };
}

/**
 * Validates arguments, asks the policy engine, and runs the tool only if the decision allows it.
 * Every tool call goes through here, from the box (MCP) and from Rift's own model alike.
 */
export async function callTool(
  tools: ReadonlyMap<string, RiftTool>,
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
): Promise<ToolResult> {
  const tool = tools.get(name);
  if (!tool) return fail(`Unknown tool "${name}".`);
  const parsed = tool.input.safeParse(rawArgs);
  if (!parsed.success) {
    return fail(
      `Invalid arguments for ${name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}`,
    );
  }
  const decision = decide(
    tool.policy,
    parsed.data,
    decisionContext(ctx, actionHash(name, parsed.data)),
  );
  if (decision.outcome === "deny")
    return fail(`Not allowed (${decision.reason}). Tell the user you can't do this.`);
  if (decision.outcome === "ask" || decision.outcome === "draft") {
    return fail(
      `This needs the user's OK first (${decision.reason}). Ask them in plain words before trying again.`,
    );
  }
  return tool.run(ctx, parsed.data);
}

export function toolMap(tools: readonly RiftTool[]): ReadonlyMap<string, RiftTool> {
  return new Map(tools.map((t) => [t.name, t]));
}
