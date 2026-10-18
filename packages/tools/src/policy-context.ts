import { createHash } from "node:crypto";
import { CapabilitySchema, type DecisionContext, type Grant } from "@rift/policy";
import type { ToolContext } from "./context.js";

/** Hash of the exact tool and arguments: what an approval card is bound to (ADR-0010 §4). */
export function actionHash(tool: string, args: unknown): string {
  return createHash("sha256")
    .update(`${tool}\n${JSON.stringify(args)}`)
    .digest("hex");
}

/**
 * The decision context for a turn. `grants` holds only what code has just verified (a once-grant
 * from a settled approval); standing grants for others come with later tools.
 */
export function decisionContext(
  ctx: ToolContext,
  hash: string,
  grants: readonly Grant[] = [],
): DecisionContext {
  const claimed = ctx.claims.run;
  // A school mail run (ADR-0023) is unattended with one approved capability: filing School items
  // (note.write). `callTool` lets it call nothing but school_mail_items anyway.
  const run: DecisionContext["run"] =
    claimed.kind === "interactive"
      ? { kind: "interactive", chatId: ctx.claims.conversationId }
      : claimed.kind === "school_mail"
        ? {
            kind: "automation",
            mode: "do_it",
            routineId: "school_mail",
            routineVersion: 0,
            manifest: [{ capability: "note.write", target: {} }],
            preview: false,
          }
        : {
            kind: "automation",
            mode: claimed.mode,
            routineId: claimed.routineId,
            routineVersion: 0,
            manifest: (ctx.manifest ?? []).flatMap((c) => {
              const parsed = CapabilitySchema.safeParse(c);
              return parsed.success ? [{ capability: parsed.data, target: {} }] : [];
            }),
            preview: false,
          };
  return {
    now: ctx.now.getTime(),
    actor: { tier: "owner", verified: true },
    run,
    taint: { tainted: ctx.claims.tainted, typedSlotsOnly: false },
    actionHash: hash,
    grants: [...grants],
  };
}
