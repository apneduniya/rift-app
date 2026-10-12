import { schema, withUser } from "@rift/db";
import { uuidv7 } from "@rift/core";
import { z } from "zod";
import { fail, ok, type ToolContext, type TriggerMessage } from "../context.js";
import { riftTool } from "../registry.js";
import { ownDescriptor, sha256 } from "./common.js";

/** Exactly one emoji as WhatsApp sends it (same check as `@rift/channels` does inbound). */
const ONE_EMOJI = /^\p{RGI_Emoji}$/v;

const Input = z.strictObject({
  emoji: z
    .string()
    .regex(ONE_EMOJI, "must be exactly one emoji, e.g. 👍 or ❤️")
    .describe("One emoji, e.g. 👍 or ❤️."),
});

/**
 * The channel id of the message this turn answers: the latest trigger that is a message (not a
 * reaction), and for an edited message the original it changed (that is the id WhatsApp knows).
 */
export function answeredMessageId(triggers: readonly TriggerMessage[]): string | undefined {
  const last = triggers.findLast((t) => !t.reaction && t.channelMessageId);
  return last?.revisionOf ?? last?.channelMessageId;
}

/** A WhatsApp reaction to the message being answered, instead of a text reply. */
export const reactToMessage = riftTool({
  name: "react_to_message",
  description:
    'React with one emoji to the message you are answering, instead of a text reply. Use it for a simple "thanks" or "ok" when nothing else needs saying.',
  input: Input,
  // A reaction is a message to the user in their own chat, like send_to_user.
  policy: ownDescriptor("message.self"),
  async run(ctx: ToolContext, args) {
    const messageId = answeredMessageId(ctx.triggers);
    if (!messageId) return fail("There is no message to react to in this turn. Use send_to_user.");
    // A saved fact's receipt only goes out with a message.
    if (ctx.claims.scope.kind === "private" && ctx.receipts.length > 0) {
      return fail("You saved something this turn, so reply with send_to_user instead.");
    }
    const payload = { text: "", reaction: { emoji: args.emoji, messageId } };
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
