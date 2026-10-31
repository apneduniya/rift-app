import { uuidv7 } from "@rift/core";
import { schema, withUser } from "@rift/db";
import type { Capability } from "@rift/policy";
import { and, eq, isNull } from "drizzle-orm";
import { fail, ok, type ToolContext, type ToolResult } from "./context.js";
import type { RiftTool, UndoCall } from "./registry.js";

/**
 * What Otie did, for the person's Home (MVP scope Part 6 C "What Otie did recently, each with Undo
 * for 24 hours"). Approved actions are recorded by the approval path; automatic own-data writes
 * (an event added to or moved on the person's own calendar) are recorded here, with the inverse
 * call when one exists. Undo runs that call through the policy again (ADR-0010 as built).
 */
export const UNDO_WINDOW_MS = 24 * 3_600_000;

/** Delivery evidence only: the provider's id for what was sent or created, never content. */
export function evidenceOf(result: ToolResult): { id: string } | null {
  if (!result.ok) return null;
  const id = (result.data as { id?: unknown } | null)?.id;
  return typeof id === "string" ? { id: id.slice(0, 300) } : null;
}

/** The tool's own summary and undo for these arguments and result (never throws). */
export function describeAction(
  tool: RiftTool,
  args: unknown,
  result: ToolResult,
): { summary: string | null; undo: UndoCall | null } {
  try {
    const summary = tool.record?.summary(args, result.ok ? result.data : undefined) ?? null;
    const undo = result.ok ? (tool.record?.undo?.(args, result.data) ?? null) : null;
    return { summary: summary?.slice(0, 300) ?? null, undo };
  } catch {
    return { summary: null, undo: null };
  }
}

/** Records a successful automatic write once per turn and action (a retry adds nothing). */
export async function recordAuto(
  ctx: ToolContext,
  a: {
    tool: RiftTool;
    name: string;
    args: unknown;
    hash: string;
    capability: Capability;
    result: ToolResult;
  },
): Promise<void> {
  const { summary, undo } = describeAction(a.tool, a.args, a.result);
  await withUser(ctx.db, ctx.claims.userId, (tx) =>
    tx
      .insert(schema.actionExecutions)
      .values({
        id: uuidv7(),
        userId: ctx.claims.userId,
        idempotencyKey: `auto:${ctx.claims.turnId}:${a.hash}`,
        auto: true,
        capability: a.capability,
        tool: a.name,
        actionHash: a.hash,
        status: "succeeded",
        evidence: evidenceOf(a.result),
        summary,
        undo,
      })
      .onConflictDoNothing({ target: schema.actionExecutions.idempotencyKey }),
  );
}

const AE = schema.actionExecutions;

/**
 * Undoes one recorded action: only the person's own, only within 24 hours, only once, and only
 * if it has an inverse call. The call goes through the policy like any other: if it needs the
 * user's OK (removing an event always does since 2026-10-18; a move does once guests are on it),
 * `call` makes that an approval card and nothing is undone until they say yes. A caller that
 * can't make cards refuses instead.
 */
export async function undoAction(
  ctx: ToolContext,
  executionId: string,
  call: (tool: string, input: unknown) => Promise<ToolResult>,
): Promise<ToolResult> {
  const userId = ctx.claims.userId;
  const claimed = await withUser(ctx.db, userId, async (tx) => {
    const [row] = await tx.select().from(AE).where(eq(AE.id, executionId));
    if (!row) return { error: "There's nothing to undo here." };
    const undo = row.undo as UndoCall | null;
    if (!undo || row.status !== "succeeded") return { error: "This can't be undone." };
    if (row.undoneAt) return { error: "This was already undone." };
    if (ctx.now.getTime() - row.createdAt.getTime() > UNDO_WINDOW_MS)
      return { error: "Undo is only available for 24 hours." };
    const won = await tx
      .update(AE)
      .set({ undoneAt: ctx.now })
      .where(and(eq(AE.id, executionId), isNull(AE.undoneAt)))
      .returning({ id: AE.id });
    return won.length > 0 ? { undo } : { error: "This was already undone." };
  });
  if ("error" in claimed) return fail(claimed.error);

  let result: ToolResult;
  try {
    result = await call(claimed.undo.tool, claimed.undo.input);
  } catch {
    result = fail("The app didn't respond.");
  }
  // The policy wants the person's yes first (a delete always asks; guests were added since): the
  // card is in their chat and on the Approvals page, and nothing has been undone yet.
  const needsYes =
    result.ok && (result.data as { needs_approval?: unknown } | null)?.needs_approval === true;
  await withUser(ctx.db, userId, async (tx) => {
    if (!result.ok || needsYes) {
      // Released, so the person can try again.
      await tx.update(AE).set({ undoneAt: null }).where(eq(AE.id, executionId));
      return;
    }
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(),
      userId,
      actor: "user",
      type: "action.undone",
      data: { execution_id: executionId, tool: claimed.undo.tool },
    });
  });
  if (needsYes) return ok({ undone: false, needs_approval: true });
  if (result.ok) return ok({ undone: true });
  // Said to the person on the portal, not the model: never the app's raw error.
  return fail(
    result.error.startsWith("This needs")
      ? "Someone else is on that event now, so undoing it needs your OK. Ask Otie in your chat."
      : "Couldn't undo it. Try again in a minute, or ask Otie in your chat.",
  );
}
