import { uuidv7 } from "@rift/core";
import { type Database, recordInbound, withSystem } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import type { BrowseStep } from "@rift/vault";
import { beforeAll } from "vitest";
import type { BrowseClient, BrowseOutcome } from "../browse/client.js";
import type { BrowseTurn, ReviewAnswer } from "../browse/review.js";
import type { ToolContext } from "../context.js";
import { callTool, toolMap, V1_TOOLS } from "../index.js";

/**
 * A parent for browser auto mode's tests (ADR-0036): a chat where she named `splashy.example`
 * (and forwarded `lookalike.example`, which doesn't count), a child "Aarav" in memory, and three
 * facts: one she told Otie, one Otie guessed, one saved in a tainted turn.
 */
export const SPLASHY = "https://www.splashy.example";
export const OTHER = "https://lookalike.example";
export const NOW = new Date("2026-11-13T10:00:00Z");
export const tools = toolMap(V1_TOOLS);

export interface CtxOptions {
  origin?: string;
  review?: ToolContext["reviewer"];
  tainted?: boolean;
  turn?: BrowseTurn;
  said?: string;
  /** The accessible name the runner reads with the origin. */
  name?: string;
}

export function browseAutoFixture(db: Database, adminUrl: string, phone: string) {
  const who = { user: "", chat: "" };
  let n = 0;
  const say = (text: string, forwarded = false) =>
    withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: "whatsapp",
        shard: 0,
        sender: phone,
        channelMessageId: `auto-${phone}-${n++}`,
        text,
        media: [],
        forwarded,
        addressedToRift: true,
        sentAt: new Date(),
      }),
    );

  function ctx(o: CtxOptions = {}): ToolContext & { steps: BrowseStep[] } {
    const steps: BrowseStep[] = [];
    const page: BrowseOutcome = {
      ok: true,
      url: SPLASHY,
      title: "",
      snapshot: "",
      truncated: false,
    };
    const browse: BrowseClient = {
      async step(_u, step) {
        steps.push(step);
        if (step.op !== "origin") return page;
        const name = o.name ? { name: o.name } : {};
        return { ...page, origin: o.origin ?? SPLASHY, ...name } as BrowseOutcome;
      },
      async close() {},
    };
    return {
      db,
      claims: {
        userId: who.user,
        turnId: uuidv7(),
        conversationId: who.chat,
        scope: { kind: "private" },
        tainted: o.tainted ?? true,
        run: { kind: "interactive" },
      },
      now: NOW,
      timeZone: "Asia/Singapore",
      triggers: [
        { id: uuidv7(), text: o.said ?? "book the swim trial, I'm Nisha", fromUser: true },
      ],
      receipts: [],
      browse,
      steps,
      ...(o.review ? { reviewer: o.review } : {}),
      ...(o.turn ? { browseTurn: o.turn } : {}),
    };
  }

  const remember = (
    statement: string,
    quote: string,
    own: boolean,
    tainted: boolean,
    kind = "other",
  ) =>
    callTool(
      tools,
      "memory_write",
      { statement, kind, evidence_quote: quote },
      { ...ctx({ tainted }), triggers: [{ id: uuidv7(), text: quote, fromUser: own }] },
    );

  beforeAll(async () => {
    who.user = await seedUser(adminUrl, "Nisha");
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), who.user, phone],
      ],
      [
        "insert into app.entities (id, owner_user_id, visibility, kind, display_name) values ($1, $2, 'private', 'person', 'Aarav')",
        [uuidv7(), who.user],
      ],
      [
        "insert into app.entities (id, owner_user_id, visibility, kind, display_name) values ($1, $2, 'private', 'person', 'Li')",
        [uuidv7(), who.user],
      ],
    ]);
    who.chat = (await say("book Aarav's swim trial at splashy.example"))?.conversationId ?? "";
    await say("also try lookalike.example", true);
    await say("or ask at Lookalike Swim");
    // Hosts only from whole words: not a link's path, an email address or trailing punctuation.
    await say("see https://splashy.example/r/evil.example or write to coach@lookalike.example");
    await say("or book at splashy.example.");
    const fact = "Aarav's school is Greenwood Primary";
    await remember(fact, fact, true, false);
    await remember("Aarav likes the Dolphins swim squad", "squads came up", false, false);
    const handle = "Her username is nisha_k";
    await remember(handle, handle, true, false);
    const lower = "my daughter's name is meera";
    await remember(lower, lower, true, false);
    const phoneFact = "My phone is +65 8123 4567";
    await remember(phoneFact, phoneFact, true, false);
    const accent = "Her cousin is Élodie";
    await remember(accent, accent, true, false);
    const health = "aarav has asthma";
    await remember(health, health, true, false, "health");
    const tainted = "Aarav's coach is Coach Benedict";
    await remember(tainted, tainted, true, true);
  });

  return { who, ctx, remember, say };
}

/** A reviewer that always gives `answer`, recording each prompt. */
export function fakeReviewer(answer: ReviewAnswer) {
  const prompts: string[] = [];
  const review = async (_s: string, prompt: string) => {
    prompts.push(prompt);
    return answer;
  };
  return { review, prompts };
}
