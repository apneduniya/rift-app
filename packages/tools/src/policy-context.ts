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
  // Unattended runs: a routine, a profile scan (its one tool reports to the person only), or a
  // school mail run (ADR-0024), whose only approved capability is filing School items
  // (note.write); `callTool` lets it call nothing but school_mail_items anyway. A mail alert run
  // (ADR-0034) is the same with mail_alert: it files tasks, and code sends the messages.
  const unattended =
    claimed.kind === "profile_scan"
      ? { mode: "just_tell_me" as const, routineId: `profile-scan:${claimed.scanId}` }
      : claimed.kind === "school_mail" || claimed.kind === "mail_alerts"
        ? { mode: "do_it" as const, routineId: claimed.kind }
        : claimed.kind === "automation"
          ? { mode: claimed.mode, routineId: claimed.routineId }
          : null;
  const manifest: string[] =
    claimed.kind === "school_mail" || claimed.kind === "mail_alerts"
      ? ["note.write"]
      : [...(ctx.manifest ?? [])];
  const run: DecisionContext["run"] =
    unattended === null
      ? { kind: "interactive", chatId: ctx.claims.conversationId }
      : {
          kind: "automation",
          mode: unattended.mode,
          routineId: unattended.routineId,
          routineVersion: 0,
          manifest: manifest.flatMap((c) => {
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
