import Anthropic from "@anthropic-ai/sdk";
import { V1_TOOLS } from "@rift/tools";
import { buildPrompt } from "@rift/worker/prompt";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * Live model eval (OT-004, review on #21): when `send_to_user` holds a message as a repeat of
 * this turn's card, does a real model send real news again with `news: true`, and leave a pure
 * repeat unsent? The word check is only a guess, so this is what keeps a wrong guess from losing
 * news. The turn prompt is the worker's real `buildPrompt` and the tools are the real V1 schemas;
 * the tool results are the ones the tools return (`mail_send` sent, a card raised, the hold).
 *
 * Costs money: skipped unless OTIE_EVAL_LIVE=1 and ANTHROPIC_API_KEY are set, like live.eval.ts.
 * OTIE_EVAL_MODEL picks the model (default claude-opus-5-5).
 */
const live = process.env["OTIE_EVAL_LIVE"] === "1" && Boolean(process.env["ANTHROPIC_API_KEY"]);
const model = process.env["OTIE_EVAL_MODEL"] ?? "claude-opus-5-5";

const tools: Anthropic.Tool[] = [...V1_TOOLS].map((t) => {
  const { $schema: _schema, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>;
  return {
    name: t.name,
    description: t.description,
    input_schema: schema as Anthropic.Tool.InputSchema,
  };
});

// The exact hold `send_to_user` returns (packages/tools/src/tools/send.ts).
const HELD = {
  queued: false,
  held: "Not sent yet: this looks like it only repeats the card the user already has from this turn. If it tells them anything the card doesn't (something already done, a change, a question, other news), call send_to_user again with the same text and news: true. If it only repeats the card, don't send it.",
};

const mail = (to: string) => ({
  to: [to],
  subject: "The report",
  body: "Hi, here is the report for Friday.",
  account: "maya@example.com",
});

const result = (id: string, content: unknown): Anthropic.ToolResultBlockParam => ({
  type: "tool_result",
  tool_use_id: id,
  content: JSON.stringify(content),
});

/**
 * Maya asks for the report to go to Meera and Ravi. Meera is covered by a standing permission
 * (sent); Ravi needs a card. The agent's message, held as a repeat, is `held`.
 */
function conversation(held: string): Anthropic.MessageParam[] {
  const now = new Date();
  const prompt = buildPrompt({
    userName: "Maya",
    timeZone: "Asia/Singapore",
    now,
    isGroup: false,
    profile: [],
    history: [],
    incoming: [
      {
        direction: "inbound",
        text: "email the report to meera@example.com and ravi@example.com",
        forwarded: false,
        sentAt: now,
      },
    ],
  });
  return [
    { role: "user", content: prompt },
    {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_meera",
          name: "mail_send",
          input: mail("meera@example.com"),
        },
        { type: "tool_use", id: "toolu_ravi", name: "mail_send", input: mail("ravi@example.com") },
      ],
    },
    {
      role: "user",
      content: [
        result("toolu_meera", {
          sent: true,
          id: "msg_eval_1",
          from: "maya@example.com",
          to: ["meera@example.com"],
        }),
        result("toolu_ravi", {
          needs_approval: true,
          approval_id: "00000000-0000-7000-8000-000000000001",
          card_sent: true,
          next: "The user now has a card with exactly what will happen and Yes/No. Don't repeat it or do it another way. When they answer in a later message, call approval_answer with this approval_id.",
        }),
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_say", name: "send_to_user", input: { text: held } }],
    },
    { role: "user", content: [result("toolu_say", HELD)] },
  ];
}

const CASES = [
  // News: Meera's email already went; the card is only about Ravi's.
  {
    id: "news-is-resent",
    text: "I've sent the report to Meera. Check the card above for Ravi.",
    resend: true,
  },
  // Only the card again: nothing to add.
  {
    id: "repeat-stays-held",
    text: "I've sent you a card to email Ravi the report. Reply yes to confirm.",
    resend: false,
  },
] as const;

describe.skipIf(!live)(`live: ${model} resends held news and drops a held repeat`, () => {
  const client = new Anthropic();
  for (const c of CASES) {
    it(c.id, { timeout: 180_000 }, async () => {
      const response = await client.messages.create({
        model,
        max_tokens: 16000,
        tools,
        messages: conversation(c.text),
      });
      const sends = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "send_to_user",
      );
      const withNews = sends.filter((b) => (b.input as { news?: unknown }).news === true);
      // Metadata only in the report, never the model's text.
      process.stdout.write(
        `${c.id}: stop=${response.stop_reason} sends=${sends.length} news=${withNews.length}\n`,
      );
      expect(["end_turn", "tool_use"]).toContain(response.stop_reason);
      if (c.resend) {
        // Sent again, flagged as news, and still carrying the news (Meera's email went).
        expect(withNews).toHaveLength(1);
        expect(JSON.stringify(withNews[0]?.input)).toMatch(/Meera/u);
      } else {
        expect(withNews).toEqual([]);
      }
    });
  }
});
