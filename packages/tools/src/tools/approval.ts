import { z } from "zod";
import { answerApproval } from "../approvals.js";
import type { ToolContext } from "../context.js";
import { riftTool } from "../registry.js";
import { ownDescriptor } from "./common.js";

/**
 * The user's answer to an approval card (ADR-0010 §4). The model only relays which card and what
 * it heard; code checks the user's own words before anything runs. The action itself is checked
 * by its own descriptor when it runs, so this tool is only `message.self`.
 */
export const approvalAnswer = riftTool({
  name: "approval_answer",
  description:
    "After you sent an approval card (a tool returned needs_approval) and the user replied: pass the approval_id and their answer. On yes it does the action once; 'always' (only when the card offered it) also allows the same thing on that site from now on; a 👍 or 'ok' is not a yes.",
  input: z.strictObject({
    approval_id: z.uuid(),
    answer: z.enum(["yes", "always", "no"]),
  }),
  policy: ownDescriptor("message.self"),
  run: (ctx: ToolContext, args) => answerApproval(ctx, args.approval_id, args.answer),
});
