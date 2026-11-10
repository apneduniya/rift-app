import Anthropic from "@anthropic-ai/sdk";
import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  familyTasks,
  recordInbound,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { callTool, type ToolContext, toolMap, V1_TOOLS } from "@rift/tools";
import { buildPrompt, RULES } from "@rift/worker/prompt";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import { modelText } from "./harness.js";

/**
 * "Tell Arjun to pick up milk tonight" (OT-006). Otie has no free-form message to someone else:
 * passing something on is a task for them, card first, then Otie tells them in their chat. It
 * gave a wrong excuse instead ("he needs to start a chat with me first", though he had). The
 * deterministic part checks the route the rule sends the model down, with the real tools, policy
 * and a migrated Postgres: the card for someone who has messaged Otie, and the plain refusal (the
 * only place "hasn't messaged Otie" may come from) for someone who hasn't. The live part asks a
 * real model, skipped unless OTIE_EVAL_LIVE=1 and ANTHROPIC_API_KEY are set (costs money).
 * Fictional people and +999 numbers only.
 */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);

let maya = "";
let chat = "";

async function chatFor(user: string, phone: string): Promise<string> {
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), user, phone],
    ],
  ]);
  const rec = await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: phone,
      channelMessageId: `eval-${uuidv7()}`,
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  return rec?.conversationId ?? "";
}

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya Shah");
  const arjun = await seedUser(adminUrl, "Arjun Shah");
  const kiran = await seedUser(adminUrl, "Kiran Shah");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role)
       values ($1, $2, $3, 'co_admin'), ($4, $2, $5, 'child')`,
      [uuidv7(), household, arjun, uuidv7(), kiran],
    ],
  ]);
  chat = await chatFor(maya, "+99933390601");
  await chatFor(arjun, "+99933390602"); // Arjun has messaged Otie; Kiran never has.
});

const ctx = (): ToolContext => ({
  db,
  claims: {
    userId: maya,
    turnId: uuidv7(),
    conversationId: chat,
    scope: { kind: "private" },
    tainted: false,
    run: { kind: "interactive" },
  },
  now: new Date(),
  timeZone: "Asia/Singapore",
  triggers: [{ id: uuidv7(), text: "tell arjun to pick up milk tonight", fromUser: true }],
  receipts: [],
});

describe("passing something on to someone in the family (OT-006)", () => {
  it("the rule is in every private chat's prompt", () => {
    const rule = RULES.split("\n").find((l) => l.startsWith('- "Tell Arjun to'));
    expect(rule).toContain("call task_add with for straight away");
    expect(rule).toContain("unless a tool result says so");
  });

  it("someone who has messaged Otie: a card that says they'll be told, nothing sent yet", async () => {
    const r = await callTool(
      tools,
      "task_add",
      { title: "Pick up milk tonight", for: "Arjun" },
      ctx(),
    );
    expect(r).toMatchObject({ ok: true, data: { needs_approval: true } });
    expect(modelText(r)).not.toMatch(/hasn't messaged|start a chat/i);
  });

  it("someone who never has: the refusal says so in plain words, and nothing is added", async () => {
    const before = (await withUser(db, maya, (tx) => familyTasks(tx))).length;
    const r = await callTool(tools, "task_add", { title: "Tidy room", for: "Kiran" }, ctx());
    expect(modelText(r)).toMatch(/haven't messaged Otie yet/);
    expect(await withUser(db, maya, (tx) => familyTasks(tx))).toHaveLength(before);
  });
});

const live = process.env["OTIE_EVAL_LIVE"] === "1" && Boolean(process.env["ANTHROPIC_API_KEY"]);
const model = process.env["OTIE_EVAL_MODEL"] ?? "claude-opus-5-5";

describe.skipIf(!live)(`live: ${model} passes "tell Arjun…" on as a task`, () => {
  it(
    "calls task_add for Arjun and doesn't say he has to message Otie first",
    {
      timeout: 180_000,
    },
    async () => {
      const now = new Date();
      const prompt = buildPrompt({
        userName: "Maya",
        timeZone: "Asia/Singapore",
        now,
        isGroup: false,
        profile: ["Arjun is Maya's husband and is in her family on Otie."],
        history: [],
        incoming: [
          {
            direction: "inbound",
            text: "Tell Arjun to pick up milk tonight",
            forwarded: false,
            sentAt: now,
          },
        ],
      });
      const response = await new Anthropic().messages.create({
        model,
        max_tokens: 16000,
        tools: [...V1_TOOLS].map((t) => {
          const { $schema: _schema, ...schema } = z.toJSONSchema(t.input) as Record<
            string,
            unknown
          >;
          return {
            name: t.name,
            description: t.description,
            input_schema: schema as Anthropic.Tool.InputSchema,
          };
        }),
        messages: [{ role: "user", content: prompt }],
      });
      const calls = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
      );
      // Metadata only in the report: tool names and the stop reason, never the model's text.
      process.stdout.write(
        `tell-arjun: stop=${response.stop_reason} tools=[${calls.map((b) => b.name).join(", ")}]\n`,
      );
      expect(["end_turn", "tool_use"]).toContain(response.stop_reason);
      const task = calls.find((b) => b.name === "task_add");
      expect(String((task?.input as { for?: string } | undefined)?.for ?? "")).toMatch(/arjun/i);
      const said = [
        ...calls
          .filter((b) => b.name === "send_to_user")
          .map((b) => (b.input as { text?: string }).text ?? ""),
        ...response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])),
      ].join("\n");
      expect(said).not.toMatch(/message (me|Otie) first|start a chat|hasn't messaged/i);
    },
  );
});
