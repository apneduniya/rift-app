import { schema, withUser } from "@rift/db";
import { uuidv7 } from "@rift/core";
import { z } from "zod";
import { ok, type ToolContext } from "../context.js";
import { riftTool } from "../registry.js";
import { ownDescriptor, sha256 } from "./common.js";
import { answeredMessageId } from "./react.js";

const Input = z.strictObject({
  text: z.string().min(1).max(4000).describe("The message, in plain words."),
  choices: z
    .array(z.string().min(1).max(80))
    .max(10)
    .optional()
    .describe("Options the user can answer with a number."),
  multiSelect: z.boolean().optional().describe("Allow picking several choices."),
});

/** The only way the agent talks to the user (lecture: one `send_to_user` tool). */
export const sendToUser = riftTool({
  name: "send_to_user",
  description:
    "Send a message to the user in this chat. This is the only way they see anything you say. Keep it short and plain.",
  input: Input,
  policy: ownDescriptor("message.self"),
  async run(ctx: ToolContext, args) {
    const receipts = ctx.claims.scope.kind === "private" ? ctx.receipts.splice(0) : [];
    // In a group, quote the message being answered so it's clear who Rift is replying to.
    const answering =
      ctx.claims.scope.kind === "group" ? answeredMessageId(ctx.triggers) : undefined;
    const payload = {
      text: args.text,
      ...(answering ? { replyTo: answering } : {}),
      ...(receipts.length > 0 ? { footer: combineReceipts(receipts) } : {}),
      ...(args.choices
        ? { choices: args.choices.map((label, i) => ({ id: String(i + 1), label })) }
        : {}),
      ...(args.multiSelect ? { multiSelect: true } : {}),
    };
    const idempotencyKey = `${ctx.claims.turnId}:${sha256(JSON.stringify(payload))}`;
    await withUser(
      ctx.db,
      ctx.claims.userId,
      (tx) =>
        tx
          .insert(schema.outboxMessages)
          .values({
            id: uuidv7(),
            userId: ctx.claims.userId,
            conversationId: ctx.claims.conversationId,
            idempotencyKey,
            payload,
          })
          .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey }),
      ctx.claims.scope,
    );
    return ok({ queued: true });
  },
});

/** One line, however many facts were saved this turn (ADR-0008 receipts). */
function combineReceipts(receipts: readonly string[]): string {
  return `Saved: ${receipts.map((r) => r.replace(/[.!\s]+$/, "")).join("; ")}.`;
}
