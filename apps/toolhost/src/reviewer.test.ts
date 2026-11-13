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

function setup(
  reply: () => Promise<Response>,
  timeoutMs?: number,
  retryMinMs?: number,
  noPlan = false,
) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
    [];
  const asked: string[] = [];
  const review = boxReviewer({
    db,
    boxes: {
      forTurn: async (_user, provider) => {
        asked.push(provider);
        return noPlan ? null : { endpoint: ENDPOINT, account: OWNER };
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
    ...(retryMinMs ? { retryMinMs } : {}),
  })(claims);
  return { review, sent, asked };
}

describe("boxReviewer", () => {
  it("asks the box the turn runs on, with its provider, plan and the person's folder", async () => {
    const { review, sent, asked } = setup(async () =>
      Response.json({ ok: true, text: "allow needed_for_request" }),
    );
    expect(await review("Sys.", "Step.")).toEqual({
      ok: true,
      text: "allow needed_for_request",
      attempts: 1,
    });
    expect(asked).toEqual(["claude"]);
    expect(sent[0]?.url).toBe("http://box.test/review");
    expect(sent[0]?.headers["authorization"]).toBe(`Bearer ${ENDPOINT.token}`);
    expect(sent[0]?.body).toMatchObject({
      provider: "claude",
      account: OWNER,
      cwd: `/w/members/${claims.userId}`,
      system: "Sys.",
      prompt: "Step.",
    });
    // A second under what's left of the toolhost's 8 s.
    expect(sent[0]?.body["timeoutMs"]).toBeGreaterThan(6_000);
    expect(sent[0]?.body["timeoutMs"]).toBeLessThanOrEqual(7_000);
  });

  it("turns a box error, a bad answer or a slow box into a code", async () => {
    const down = setup(async () => new Response("nope", { status: 502 }));
    expect(await down.review("s", "p")).toEqual({ ok: false, code: "http_502", attempts: 1 });
    const odd = setup(async () => Response.json({ verdict: "allow" }));
    expect(await odd.review("s", "p")).toEqual({ ok: false, code: "bad_answer", attempts: 1 });
    const box = setup(async () => Response.json({ ok: false, code: "auth_required" }));
    expect(await box.review("s", "p")).toEqual({ ok: false, code: "auth_required", attempts: 1 });
    const slow = setup(() => new Promise<Response>(() => undefined), 50);
    expect(await slow.review("s", "p")).toMatchObject({ ok: false, code: "timeout" });
  });
});

/** Replies in turn; the last one repeats. */
const replies = (...rs: Array<() => Promise<Response>>) => {
  let i = 0;
  return () => (rs[Math.min(i++, rs.length - 1)] as () => Promise<Response>)();
};
const json = (body: unknown) => async () => Response.json(body);
/** `busy` after 150 ms; and a box that never answers. */
const slowBusy = () =>
  new Promise<Response>((r) =>
    setTimeout(() => r(Response.json({ ok: false, code: "busy" })), 150),
  );
const hang = () => new Promise<Response>(() => undefined);
/** No connection to the box (what `fetch` throws). */
const down = async (): Promise<Response> => {
  throw new TypeError("fetch failed");
};

describe("boxReviewer's one retry", () => {
  const busy = json({ ok: false, code: "busy" });
  const allow = json({ ok: true, text: "allow needed_for_request" });

  it("no plan for the turn: asks, and records that no box call was made (review bot on #103)", async () => {
    const { review, sent } = setup(replies(allow), undefined, undefined, true);
    expect(await review("s", "p")).toEqual({ ok: false, code: "no_plan", attempts: 0 });
    expect(sent).toHaveLength(0);
  });

  it("a 200 reply that isn't JSON is a bad answer (review bot on #103)", async () => {
    const { review } = setup(async () => new Response("<html>", { status: 200 }));
    expect(await review("s", "p")).toMatchObject({ ok: false, code: "bad_answer", attempts: 1 });
  });

  it("busy, then allow: allowed on the second call", async () => {
    const { review, sent } = setup(replies(busy, allow));
    expect(await review("s", "p")).toEqual({
      ok: true,
      text: "allow needed_for_request",
      attempts: 2,
    });
    expect(sent).toHaveLength(2);
  });

  it("a failed start, then a timeout: asks", async () => {
    const { review } = setup(
      replies(json({ ok: false, code: "spawn_failed" }), json({ ok: false, code: "timeout" })),
    );
    expect(await review("s", "p")).toEqual({ ok: false, code: "timeout", attempts: 2 });
  });

  it("a box it can't reach is tried once more", async () => {
    const { review, sent } = setup(replies(down, allow));
    expect(await review("s", "p")).toMatchObject({ ok: true, attempts: 2 });
    expect(sent).toHaveLength(2);
  });

  it("never retries a timeout, a sign-in, plan or refusal problem, a bad answer or a 4xx", async () => {
    for (const first of [
      json({ ok: false, code: "timeout" }),
      json({ ok: false, code: "auth_required" }),
      json({ ok: false, code: "usage_limit" }),
      json({ ok: false, code: "unavailable" }),
      json({ ok: false, code: "failed" }),
      json({ verdict: "allow" }),
      async () => new Response("bad", { status: 400 }),
      async () => new Response("no", { status: 404 }),
    ]) {
      const { review, sent } = setup(replies(first, allow));
      expect(await review("s", "p")).toMatchObject({ ok: false, attempts: 1 });
      expect(sent).toHaveLength(1);
    }
  });

  it("no retry without enough budget left, and the whole thing stays within it", async () => {
    const late = setup(slowBusy, 400, 300); // 250 ms left after the first: under the 300 needed
    expect(await late.review("s", "p")).toEqual({ ok: false, code: "busy", attempts: 1 });
    expect(late.sent).toHaveLength(1);
    const bounded = setup(replies(busy, hang), 300, 100);
    const started = Date.now();
    expect(await bounded.review("s", "p")).toEqual({ ok: false, code: "timeout", attempts: 2 });
    expect(Date.now() - started).toBeLessThan(450);
    expect(bounded.sent[1]?.body["timeoutMs"]).toBe(1_500); // never under the box's minimum
  });
});
