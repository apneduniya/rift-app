import { uuidv7 } from "@rift/core";
import { createDatabase } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import type { TurnClaims } from "@rift/tools";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { boxReviewer } from "./reviewer.js";

/** The reviewer's call into the person's box (ADR-0036): their plan, sign-in and folder. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const ENDPOINT = {
  boxId: null,
  url: "http://box.test",
  token: "test-only-box-token-0123456789",
  workspaceRoot: "/w",
};
let claims: TurnClaims;
const OWNER = "0199f0a1-0000-7000-8000-00000000000a"; // a parent's shared plan

beforeAll(async () => {
  const userId = await seedUser(adminUrl, "Meera");
  claims = {
    userId,
    turnId: uuidv7(),
    conversationId: uuidv7(),
    scope: { kind: "private" },
    tainted: true,
    run: { kind: "interactive" },
  };
  await seed(adminUrl, [
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', '+99922220181', $2)",
      [claims.conversationId, userId],
    ],
    [
      "insert into app.turns (id, user_id, conversation_id, provider) values ($1, $2, $3, 'claude')",
      [claims.turnId, userId, claims.conversationId],
    ],
  ]);
});

function setup(reply: () => Promise<Response>, timeoutMs?: number) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
    [];
  const asked: string[] = [];
  const review = boxReviewer({
    db,
    boxes: {
      forTurn: async (_user, provider) => {
        asked.push(provider);
        return { endpoint: ENDPOINT, account: OWNER };
      },
    },
    fetch: async (url, init) => {
      sent.push({
        url: String(url),
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return reply();
    },
    ...(timeoutMs ? { timeoutMs } : {}),
  })(claims);
  return { review, sent, asked };
}

describe("boxReviewer", () => {
  it("asks the box the turn runs on, with its provider, plan and the person's folder", async () => {
    const { review, sent, asked } = setup(async () =>
      Response.json({ ok: true, text: "allow needed_for_request" }),
    );
    expect(await review("Sys.", "Step.")).toEqual({ ok: true, text: "allow needed_for_request" });
    expect(asked).toEqual(["claude"]);
    expect(sent[0]?.url).toBe("http://box.test/review");
    expect(sent[0]?.headers["authorization"]).toBe(`Bearer ${ENDPOINT.token}`);
    expect(sent[0]?.body).toEqual({
      provider: "claude",
      account: OWNER,
      cwd: `/w/members/${claims.userId}`,
      system: "Sys.",
      prompt: "Step.",
      timeoutMs: 7_000,
    });
  });

  it("turns a box error, a bad answer or a slow box into a code", async () => {
    const down = setup(async () => new Response("nope", { status: 502 }));
    expect(await down.review("s", "p")).toEqual({ ok: false, code: "http_502" });
    const odd = setup(async () => Response.json({ verdict: "allow" }));
    expect(await odd.review("s", "p")).toEqual({ ok: false, code: "bad_answer" });
    const box = setup(async () => Response.json({ ok: false, code: "auth_required" }));
    expect(await box.review("s", "p")).toEqual({ ok: false, code: "auth_required" });
    const slow = setup(() => new Promise<Response>(() => undefined), 50);
    expect(await slow.review("s", "p")).toEqual({ ok: false, code: "timeout" });
  });
});
