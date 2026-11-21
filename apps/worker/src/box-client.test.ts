import { describe, expect, it } from "vitest";
import { limitedUntilOf, mergeLimit, runBoxTurn } from "./box-client.js";

describe("plan usage limits from the box's rate_limits events (ADR-0005)", () => {
  const now = Date.UTC(2026, 9, 18, 12);
  const at = (h: number) => Math.floor(now / 1000) + h * 3600;

  it("Claude rejected: limited until the window's reset", () => {
    expect(
      limitedUntilOf({ status: "rejected", primary: { usedPercent: 100, resetsAt: at(2) } }, now),
    ).toBe(new Date(at(2) * 1000).toISOString());
  });

  it("Codex: a full window, until its reset; the latest of two full windows", () => {
    expect(
      limitedUntilOf(
        {
          primary: { usedPercent: 100, resetsAt: at(1) },
          secondary: { usedPercent: 40, resetsAt: at(90) },
        },
        now,
      ),
    ).toBe(new Date(at(1) * 1000).toISOString());
    expect(
      limitedUntilOf(
        {
          primary: { usedPercent: 100, resetsAt: at(1) },
          secondary: { usedPercent: 100, resetsAt: at(90) },
        },
        now,
      ),
    ).toBe(new Date(at(90) * 1000).toISOString());
  });

  it("no reset known: tried again in an hour; usable: null", () => {
    expect(limitedUntilOf({ status: "rejected" }, now)).toBe(
      new Date(now + 3_600_000).toISOString(),
    );
    expect(limitedUntilOf({ status: "allowed", primary: { usedPercent: 80 } }, now)).toBeNull();
    expect(limitedUntilOf({ status: "allowed_warning" }, now)).toBeNull();
  });

  it("keeps a limit seen earlier in the turn: a later usable window doesn't clear it", () => {
    const limited = limitedUntilOf(
      { status: "rejected", primary: { usedPercent: 100, resetsAt: at(2) } },
      now,
    );
    const weekly = limitedUntilOf({ status: "allowed", secondary: { usedPercent: 30 } }, now);
    expect(mergeLimit(mergeLimit(undefined, limited), weekly)).toBe(limited);
    expect(mergeLimit(mergeLimit(undefined, weekly), limited)).toBe(limited);
    const later = new Date(at(5) * 1000).toISOString();
    expect(mergeLimit(limited, later)).toBe(later);
    expect(mergeLimit(undefined, null)).toBeNull();
  });
});

const box = { url: "http://box.test", token: "t" } as Parameters<typeof runBoxTurn>[0];
const request = { turnId: "t1", prompt: "hi" } as unknown as Parameters<typeof runBoxTurn>[1];
/** A box that streams these lines, then the connection drops ("other side closed"). */
const dropsAfter =
  (...lines: object[]): typeof fetch =>
  async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          const l = lines.shift();
          if (l) c.enqueue(new TextEncoder().encode(`${JSON.stringify(l)}\n`));
          else c.error(new TypeError("terminated"));
        },
      }),
    );

describe("a box stream that breaks mid-turn (OT-053)", () => {
  it("ends as box_stream, keeping the session and tool calls seen so far, never throwing", async () => {
    const out = await runBoxTurn(
      box,
      request,
      dropsAfter(
        { type: "session_init", sessionId: "s1" },
        { type: "tool_call", id: "c1", name: "mcp__rift__memory_read" },
      ),
    );
    expect(out).toMatchObject({
      status: "error",
      errorCode: "box_stream",
      sessionId: "s1",
      toolCalls: ["mcp__rift__memory_read"],
    });
  });

  it("keeps the result when the stream drops after the final event", async () => {
    const out = await runBoxTurn(box, request, dropsAfter({ type: "result", subtype: "success" }));
    expect(out.status).toBe("success");
    expect(out.errorCode).toBeUndefined();
  });

  it("a line that isn't JSON ends as box_stream", async () => {
    const out = await runBoxTurn(
      box,
      request,
      async () => new Response('{"type":"session_init",\n'),
    );
    expect(out).toMatchObject({ status: "error", errorCode: "box_stream" });
  });
});

describe("box_stream says what broke, without content (OT-126)", () => {
  it("an NDJSON stream that drops: closed, with the events seen so far", async () => {
    const out = await runBoxTurn(
      box,
      request,
      dropsAfter({ type: "session_init", sessionId: "s1" }, { type: "tool_call", name: "x" }),
    );
    expect(out.stream).toEqual({ kind: "closed", events: 2, contentType: null, firstByte: "json" });
  });

  it("a box that answers 200 with an HTML page: bad_line, html, its content type", async () => {
    const page = "<html><body>502 Bad Gateway</body></html>\n";
    const out = await runBoxTurn(
      box,
      request,
      async () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }),
    );
    expect(out).toMatchObject({ status: "error", errorCode: "box_stream" });
    expect(out.stream).toEqual({
      kind: "bad_line",
      events: 0,
      contentType: "text/html",
      firstByte: "html",
    });
    expect(JSON.stringify(out)).not.toContain("Bad Gateway");
  });

  it("a one-line error page with no trailing newline: bad_line, not no_result", async () => {
    const out = await runBoxTurn(
      box,
      request,
      async () => new Response("Bad Gateway", { headers: { "content-type": "text/plain" } }),
    );
    expect(out).toMatchObject({ status: "error", errorCode: "box_stream" });
    expect(out.stream).toEqual({
      kind: "bad_line",
      events: 0,
      contentType: "text/plain",
      firstByte: "other",
    });
    expect(JSON.stringify(out)).not.toContain("Bad Gateway");
  });

  it("a final event with no trailing newline still counts", async () => {
    const out = await runBoxTurn(
      box,
      request,
      async () => new Response('{"type":"result","subtype":"success"}'),
    );
    expect(out.status).toBe("success");
    expect(out.stream).toBeUndefined();
  });

  it("a stream that closes before sending anything: closed, none", async () => {
    const out = await runBoxTurn(box, request, dropsAfter());
    expect(out.stream).toMatchObject({ kind: "closed", events: 0, firstByte: "none" });
  });

  it("a turn that ends normally has no stream note", async () => {
    const out = await runBoxTurn(box, request, dropsAfter({ type: "result", subtype: "success" }));
    expect(out.stream).toBeUndefined();
  });
});

describe("a box agent from before documents (review bot on #117, ADR-0037 §6)", () => {
  const bodies: Record<string, unknown>[] = [];
  /** An old agent: its strict /turn schema refuses the `documents` key with a 400. */
  const oldAgent: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if ("documents" in body) return new Response('{"error":"bad request"}', { status: 400 });
    return new Response(`${JSON.stringify({ type: "result", subtype: "success" })}\n`);
  };

  it("sends the turn again once without documents, so Codex still answers from the path lines", async () => {
    bodies.length = 0;
    const out = await runBoxTurn(
      box,
      { ...request, documents: ["/w/members/u/inbox/a.pdf"] },
      oldAgent,
    );
    expect(out.status).toBe("success");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty("documents");
    expect(bodies[1]?.["turnId"]).toBe("t1");
  });

  it("doesn't retry a 400 for a turn without documents", async () => {
    bodies.length = 0;
    const refuses: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response("{}", { status: 400 });
    };
    expect((await runBoxTurn(box, request, refuses)).errorCode).toBe("http_400");
    expect(bodies).toHaveLength(1);
  });
});
