import { uuidv7 } from "@rift/core";
import { createDatabase } from "@rift/db";
import { seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { ToolContext } from "./context.js";
import { callTool, ExaWeb, toolMap, V1_TOOLS, type WebClient } from "./index.js";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const tools = toolMap(V1_TOOLS);
let priya = "";
beforeAll(async () => {
  priya = await seedUser(inject("adminUrl"), "Priya");
});

function ctx(web?: WebClient): ToolContext {
  return {
    db,
    claims: {
      userId: priya,
      turnId: uuidv7(),
      conversationId: uuidv7(),
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
    },
    now: new Date("2026-10-31T19:00:00+08:00"),
    timeZone: "Asia/Singapore",
    triggers: [],
    receipts: [],
    ...(web ? { web } : {}),
  };
}

/** A stand-in for Exa's API: records each request and answers with `body`. */
function exa(body: unknown, status = 200) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { web: new ExaWeb("test-key", f), calls };
}

describe("web search through Exa (ADR-0032)", () => {
  it("searches, sends the key only in its header, and trims each result", async () => {
    const { web, calls } = exa({
      results: [
        {
          title: " The  Penny Black ",
          url: "https://example.com/penny-black",
          publishedDate: "2026-10-01T00:00:00.000Z",
          text: "Pub showing   live football. ".repeat(40),
        },
        { title: "no url" },
      ],
    });
    const r = await callTool(
      tools,
      "web_search",
      { query: "bars showing football Singapore" },
      ctx(web),
    );
    expect(r).toMatchObject({ ok: true, untrusted: true, data: { source: "web" } });
    const results = (r as { data: { results: Array<{ title: string; snippet: string }> } }).data
      .results;
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "The Penny Black",
      url: "https://example.com/penny-black",
      published: "2026-10-01",
    });
    expect(results[0]?.snippet.length).toBeLessThanOrEqual(500);
    expect(calls[0]).toMatchObject({
      url: "https://api.exa.ai/search",
      headers: { "x-api-key": "test-key" },
      body: { query: "bars showing football Singapore", numResults: 5 },
    });
    expect(JSON.stringify(calls[0]?.body)).not.toContain("test-key");
  });

  it("reads one page, http(s) only, and says so plainly when it can't", async () => {
    const { web } = exa({
      results: [{ title: "Menu", url: "https://example.com/menu", text: "Open 5pm to 1am." }],
    });
    expect(
      await callTool(tools, "web_page", { url: "https://example.com/menu" }, ctx(web)),
    ).toMatchObject({ ok: true, untrusted: true, data: { page: { text: "Open 5pm to 1am." } } });
    expect(
      await callTool(tools, "web_page", { url: "file:///etc/passwd" }, ctx(web)),
    ).toMatchObject({ ok: false });
    const down = exa({ error: "x" }, 500);
    expect(await callTool(tools, "web_search", { query: "anything" }, ctx(down.web))).toMatchObject(
      { ok: false, error: expect.stringContaining("500") },
    );
  });

  it("without a key, tells the model it can't look things up", async () => {
    expect(await callTool(tools, "web_search", { query: "bars" }, ctx())).toMatchObject({
      ok: false,
      error: expect.stringContaining("isn't available"),
    });
  });
});
