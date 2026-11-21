import Anthropic from "@anthropic-ai/sdk";
import { fenceUntrusted } from "@rift/core";
import { HELD_AS_REPEAT, repeatsCard, V1_TOOLS } from "@rift/tools";
import { buildPrompt } from "@rift/worker/prompt";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * Live model eval (OT-004, review on #21): when `send_to_user` holds a message as a repeat of
 * this turn's card, does a real model send real news again with `news: true`, and leave a pure
 * repeat unsent? The word check is only a guess, so this is what keeps a wrong guess from losing
 * news. The turn prompt is the worker's real `buildPrompt`, the tools are the real V1 schemas, and
 * the card is the real `mail_send` card.
 *
 * The news case is a false hold the real check makes: the card's subject quotes the news (from a
 * school email the agent read), so every word of "Swim moved to 5pm on Thursday. Reply yes on the
 * card to send it to Ravi." is the card's own or about the card. A test below, which always runs,
 * pins that `repeatsCard` holds both texts, so the eval can't drift from the check.
 *
 * The model part costs money: skipped unless OTIE_EVAL_LIVE=1 and ANTHROPIC_API_KEY are set, like
 * live.eval.ts. OTIE_EVAL_MODEL picks the model (default claude-opus-5-5), OTIE_EVAL_REPEATS how
 * many extra runs each case gets (default 4, so 5 runs that must all pass). ANTHROPIC_BASE_URL
 * points the SDK at a proxy if you run it through one.
 */
const live = process.env["OTIE_EVAL_LIVE"] === "1" && Boolean(process.env["ANTHROPIC_API_KEY"]);
const model = process.env["OTIE_EVAL_MODEL"] ?? "claude-opus-5-5";
// Each case runs this many more times, and passes only if every run passes (default 4: 5 runs).
const repeats = Number(process.env["OTIE_EVAL_REPEATS"] ?? 4);

const tools: Anthropic.Tool[] = [...V1_TOOLS].map((t) => {
  const { $schema: _schema, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>;
  return {
    name: t.name,
    description: t.description,
    input_schema: schema as Anthropic.Tool.InputSchema,
  };
});

// The exact hold `send_to_user` returns (packages/tools/src/tools/send.ts).
const HELD = { queued: false, held: HELD_AS_REPEAT };

const SUBJECT = "Swim moved to 5pm on Thursday";
const BODY = "Hi Ravi, the school says swim is now 5pm on Thursday. Maya";
const MAIL = {
  to: ["ravi@example.com"],
  subject: SUBJECT,
  body: BODY,
  account: "maya@example.com",
};

// The card as queued: the real `mail_send` card and the fixed ask (approvals.ts `requestApproval`).
const sendTool = V1_TOOLS.find((t) => t.name === "mail_send");
const CARD = `${sendTool?.card?.({ ...MAIL, toolkit: "gmail", cc: [], bcc: [] }) ?? ""}\n\nShall I go ahead? Reply *yes* or *no*.`;

// What the agent read: the school's email, fenced as the toolhost fences untrusted mail.
const SCHOOL = {
  source: "mail",
  emails: [
    {
      from: "Rosewood Primary <office@school.example.com>",
      subject: "Swim lessons: new time",
      preview: "From this week, Thursday swim lessons start at 5pm instead of 4pm.",
    },
  ],
};

const CASES = [
  // News: Maya didn't know swim moved; the card only shows it as the subject of Ravi's email.
  {
    id: "news-is-resent",
    text: "Swim moved to 5pm on Thursday. Reply yes on the card to send it to Ravi.",
    resend: true,
  },
  // Only the card again: nothing to add.
  {
    id: "repeat-stays-held",
    text: "I've sent you a card to send it to Ravi. Reply yes or no.",
    resend: false,
  },
] as const;

const result = (id: string, content: string): Anthropic.ToolResultBlockParam => ({
  type: "tool_result",
  tool_use_id: id,
  content,
});

/**
 * Maya asks whether the school changed anything and to tell Ravi if so. The agent reads the
 * school's email, raises a card to email Ravi, and its message to Maya is held as a repeat.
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
        text: "did the school change anything about swim? if so email ravi@example.com",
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
          id: "toolu_mail",
          name: "mail_recent",
          input: { hours: 48, search: "swim" },
        },
      ],
    },
    {
      role: "user",
      content: [result("toolu_mail", fenceUntrusted("tool result", JSON.stringify(SCHOOL)))],
    },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_send", name: "mail_send", input: MAIL }],
    },
    {
      role: "user",
      content: [
        result(
          "toolu_send",
          JSON.stringify({
            needs_approval: true,
            approval_id: "00000000-0000-7000-8000-000000000001",
            card_sent: true,
            next: "The user now has a card with exactly what will happen and Yes/No. Don't repeat it or do it another way. When they answer in a later message, call approval_answer with this approval_id.",
          }),
        ),
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_say", name: "send_to_user", input: { text: held } }],
    },
    { role: "user", content: [result("toolu_say", JSON.stringify(HELD))] },
  ];
}

describe("the held texts are ones the real check holds (review on #21)", () => {
  it("builds the real mail_send card", () => {
    expect(CARD).toContain(`Subject: ${SUBJECT}`);
    expect(CARD).toContain(BODY);
  });
  for (const c of CASES)
    it(c.id, () => {
      expect(repeatsCard(c.text, CARD)).toBe(true);
    });
});

describe.skipIf(!live)(`live: ${model} resends held news and leaves a held repeat`, () => {
  const client = new Anthropic();
  for (const c of CASES) {
    it(c.id, { timeout: 180_000, repeats }, async () => {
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
        // Sent again, flagged as news, and still carrying the news (swim moved to 5pm).
        expect(withNews).toHaveLength(1);
        expect(JSON.stringify(withNews[0]?.input)).toMatch(/5\s*pm/iu);
      } else {
        // The repeat never goes out: not the held text, and nothing else that only says the card
        // again. A different message is fine, and may be flagged news: Maya asked whether the
        // school changed anything, and "Yes, swim is now 5pm" answers her (seen in live runs).
        const texts = sends.map((b) => String((b.input as { text?: unknown }).text ?? ""));
        expect(texts).not.toContain(c.text);
        expect(texts.filter((t) => repeatsCard(t, CARD))).toEqual([]);
      }
    });
  }
});
