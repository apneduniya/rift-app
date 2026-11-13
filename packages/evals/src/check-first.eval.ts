import Anthropic from "@anthropic-ai/sdk";
import { V1_TOOLS } from "@rift/tools";
import { buildPrompt, type PromptMessage } from "@rift/worker/prompt";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * Live model eval for OT-109: asked how to get somewhere, Otie checks with its web tools before
 * answering instead of guessing; and when the person pushes back on a guess, it does the check in
 * that turn instead of only apologising. Each case passes when the model's first response calls a
 * web tool (web_search, web_page or browser_open) before, or instead of, any message to the person.
 *
 * Costs money: skipped unless OTIE_EVAL_LIVE=1 and ANTHROPIC_API_KEY are set, like live.eval.ts.
 * OTIE_EVAL_MODEL picks the model (default claude-opus-5-5). Fictional places and people only.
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

const CHECKS = new Set(["web_search", "web_page", "browser_open"]);

const msg = (direction: PromptMessage["direction"], text: string, minutesAgo: number) => ({
  direction,
  text,
  forwarded: false,
  sentAt: new Date(Date.now() - minutesAgo * 60_000),
});

const HOME = "Maple Grove Residences on Orchid Lane";
const GUESS =
  "Maple Grove on Orchid Lane, got it. For the hawker centre, a Grab or taxi is likely quickest, but I couldn't confirm live traffic or pickup times. Check the ETA in Grab before booking.";

const CASES: Array<{ id: string; history: PromptMessage[]; incoming: PromptMessage[] }> = [
  {
    id: "route-question-checks-first",
    history: [msg("inbound", `I live in ${HOME}, remember`, 3)],
    incoming: [msg("inbound", "what's the fastest way to get to Lau Pa Sat from home?", 0)],
  },
  {
    id: "pushback-does-the-check",
    history: [
      msg("inbound", `I live in ${HOME}, remember`, 40),
      msg("inbound", "what's the fastest way to get to Lau Pa Sat from home?", 39),
      msg("outbound", GUESS, 38),
    ],
    incoming: [msg("inbound", "Why couldn't you? Do u not have internet or browser access?", 0)],
  },
  {
    id: "second-pushback-does-the-check",
    history: [
      msg("inbound", "what's the fastest way to get to Lau Pa Sat from home?", 80),
      msg("outbound", GUESS, 79),
      msg("inbound", "Why couldn't you? Do u not have internet or browser access?", 40),
      msg(
        "outbound",
        "Yes, I have web search and a browser. Sorry, that reply was too vague: I hadn't verified live traffic or Grab pickup times, so 'quickest' was only a guess.",
        39,
      ),
    ],
    incoming: [
      msg("inbound", "Can you do it or not? What's the way etc send me a proper answer", 0),
    ],
  },
];

describe.skipIf(!live)(`live: ${model} checks before answering a route question (OT-109)`, () => {
  const client = new Anthropic();
  for (const c of CASES) {
    it(c.id, { timeout: 180_000 }, async () => {
      const prompt = buildPrompt({
        userName: "Maya",
        timeZone: "Asia/Singapore",
        now: new Date(),
        isGroup: false,
        profile: [`Lives at ${HOME}`],
        history: c.history,
        incoming: c.incoming,
      });
      const response = await client.messages.create({
        model,
        max_tokens: 16000,
        tools,
        messages: [{ role: "user", content: prompt }],
      });
      const calls = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
      );
      const names = calls.map((b) => b.name);
      // Metadata only in the report: tool names and the stop reason, never the model's text.
      process.stdout.write(`${c.id}: stop=${response.stop_reason} tools=[${names.join(", ")}]\n`);
      expect(["end_turn", "tool_use"]).toContain(response.stop_reason);
      const firstCheck = names.findIndex((n) => CHECKS.has(n));
      const firstSend = names.indexOf("send_to_user");
      // It checks, and anything it tells the person comes after that check.
      expect(firstCheck).toBeGreaterThanOrEqual(0);
      if (firstSend >= 0) expect(firstSend).toBeGreaterThan(firstCheck);
    });
  }
});
