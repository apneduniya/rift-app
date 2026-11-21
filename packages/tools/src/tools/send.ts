import { schema, withUser } from "@rift/db";
import { uuidv7 } from "@rift/core";
import { z } from "zod";
import { cardsThisTurn, repeatsCard } from "../approvals.js";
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
  news: z
    .boolean()
    .optional()
    .describe(
      "Only when sending again a message that was held as a repeat of this turn's card, and only if it tells them a fact, answers their question or reports something done or changed. Never for a message that only points at the card or says how to answer it.",
    ),
});

/**
 * What `send_to_user` tells the agent when it holds a message as a repeat of this turn's card. The
 * live eval (packages/evals/src/card-repeat.eval.ts) found that with a softer "if it tells them
 * anything the card doesn't… if it only repeats the card, don't send it", the model dropped held
 * news in most runs (the accepted gap, made common). So this gives it one test to apply, says
 * matching card words don't make it a repeat, and says plainly what a repeat is.
 */
export const HELD_AS_REPEAT =
  'Not sent: this looks like it only repeats the card they already have from this turn. Ask one question: does it tell them a fact, answer what they asked, or report something done or changed (even if the card shows the same words)? If yes, call send_to_user again with the same text and news: true. If it only says there is a card, what the card will do, or how to answer it ("I\'ve sent you a card…", "reply yes or no"), it is a repeat: don\'t send it again, with or without news.';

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
      ...(args.choices?.length
        ? { choices: args.choices.map((label, i) => ({ id: String(i + 1), label })) }
        : {}),
      ...(args.multiSelect ? { multiSelect: true } : {}),
    };
    const idempotencyKey = `${ctx.claims.turnId}:${sha256(JSON.stringify(payload))}`;
    const queued = await withUser(
      ctx.db,
      ctx.claims.userId,
      async (tx) => {
        // A card this turn already says what will happen and how to answer; a second message
        // saying it again ("I've sent you a card… reply yes") is noise (OT-004). Word overlap is
        // only a guess (a card can quote any text), so a match is held, not dropped: the agent
        // sends it again with `news` if it says anything new. Accepted gap: the held text isn't
        // kept, so a wrong guess in a turn that ends before the resend loses it, with no fallback
        // note (the card counts as the turn's reply).
        if (!args.choices?.length && receipts.length === 0 && !args.news) {
          const cards = await cardsThisTurn(tx, ctx.claims.conversationId, ctx.claims.turnId);
          if (cards.some((card) => repeatsCard(args.text, card))) return false;
        }
        await tx
          .insert(schema.outboxMessages)
          .values({
            id: uuidv7(),
            userId: ctx.claims.userId,
            conversationId: ctx.claims.conversationId,
            idempotencyKey,
            payload,
          })
          .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
        return true;
      },
      ctx.claims.scope,
    );
    if (!queued) return ok({ queued: false, held: HELD_AS_REPEAT });
    return ok({ queued: true });
  },
});

/** One line, however many facts were saved this turn (ADR-0008 receipts). */
function combineReceipts(receipts: readonly string[]): string {
  return `Saved: ${receipts.map((r) => r.replace(/[.!\s]+$/, "")).join("; ")}.`;
}
