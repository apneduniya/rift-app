import { statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeArgFiles } from "./arg-files.js";
import { parseClaudeAuthStatus, parseClaudeLoginUrl, sanitizeAuthCode } from "./auth.js";
import {
  ClaudeStreamDecoder,
  isClaudeAuthFailureText,
  mapRateLimitInfo,
  mapUsage,
} from "./normalize.js";
import { buildClaudeTurnArgs } from "./options.js";
import { mapClaudeUsage } from "./usage.js";

describe("ClaudeStreamDecoder (ported from rocky-proxy decoder tests)", () => {
  it("correlates input_json_delta chunks to the open tool_use block", () => {
    const d = new ClaudeStreamDecoder();
    const start = d.decode({
      type: "stream_event",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "t1", name: "Read" },
      },
    });
    expect(start.events).toEqual([{ type: "tool_call_start", id: "t1", name: "Read" }]);
    expect(
      d.decode({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "input_json_delta", partial_json: "" },
        },
      }).events,
    ).toEqual([]);
    expect(
      d.decode({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "input_json_delta", partial_json: '{"a"' },
        },
      }).events,
    ).toEqual([{ type: "tool_input_delta", id: "t1", delta: '{"a"' }]);
    d.decode({ type: "stream_event", event: { type: "content_block_stop" } });
    expect(
      d.decode({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "input_json_delta", partial_json: "x" },
        },
      }).events,
    ).toEqual([]);
  });

  it("maps text and thinking deltas, ignores signatures", () => {
    const d = new ClaudeStreamDecoder();
    expect(
      d.decode({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
      }).events,
    ).toEqual([{ type: "text_delta", text: "hi" }]);
    expect(
      d.decode({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } },
      }).events,
    ).toEqual([{ type: "thinking_delta", text: "hm" }]);
    expect(
      d.decode({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "signature_delta", signature: "s" } },
      }).events,
    ).toEqual([]);
  });

  it("returns the CLI result separately from the events", () => {
    const d = new ClaudeStreamDecoder();
    const out = d.decode({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "ok",
      num_turns: 1,
      usage: { input_tokens: 3, output_tokens: 4 },
    });
    expect(out.events).toEqual([
      { type: "usage", usage: expect.objectContaining({ totalTokens: 7 }) },
    ]);
    expect(out.result).toMatchObject({ type: "result", subtype: "success", text: "ok" });
  });

  it("carries unknown messages as raw", () => {
    expect(new ClaudeStreamDecoder().decode({ type: "something_new", x: 1 }).events).toEqual([
      { type: "raw", provider: "claude", data: { type: "something_new", x: 1 } },
    ]);
  });

  it("flags auth failures from assistant errors and auth_status", () => {
    const d = new ClaudeStreamDecoder();
    expect(
      d.decode({ type: "assistant", message: { content: [] }, error: "authentication_failed" })
        .authFailed,
    ).toBe(true);
    expect(
      d.decode({ type: "assistant", message: { content: [] }, error: "overloaded" }).authFailed,
    ).toBe(false);
    expect(
      d.decode({ type: "auth_status", isAuthenticating: false, output: [], error: "expired" })
        .authFailed,
    ).toBe(true);
  });
});

describe("usage mapping (ported from rocky-proxy usage tests)", () => {
  it("sums token usage", () => {
    expect(
      mapUsage({ input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 }, 0.5),
    ).toMatchObject({ totalTokens: 6, costUsd: 0.5 });
    expect(mapUsage(undefined)).toBeUndefined();
  });
  it("maps get_usage windows and hides unavailable limits", () => {
    expect(
      mapClaudeUsage({
        subscription_type: "max",
        rate_limits: {
          five_hour: { utilization: 10, resets_at: null },
          seven_day: { utilization: 55, resets_at: "2026-10-15T00:00:00Z" },
        },
      }),
    ).toMatchObject({
      planType: "max",
      primary: { usedPercent: 10, label: "5h" },
      secondary: { usedPercent: 55, windowMinutes: 10_080 },
    });
    expect(mapClaudeUsage({ rate_limits_available: false })).toBeUndefined();
    expect(mapClaudeUsage(undefined)).toBeUndefined();
  });
});

describe("mapRateLimitInfo (spike: utilization unit)", () => {
  it("treats ≤1 as a fraction and larger values as a percent", () => {
    expect(
      mapRateLimitInfo({ status: "allowed", rateLimitType: "seven_day", utilization: 0.5 })
        .secondary?.usedPercent,
    ).toBe(50);
    expect(
      mapRateLimitInfo({ status: "allowed", rateLimitType: "five_hour", utilization: 73 }).primary
        ?.usedPercent,
    ).toBe(73);
  });
  it("keeps the status even without a window", () => {
    expect(mapRateLimitInfo({ status: "rejected", rateLimitType: "overage" })).toEqual({
      status: "rejected",
    });
  });
});

describe("isClaudeAuthFailureText", () => {
  it.each([
    "Invalid API key · Please run /login",
    "OAuth token has expired",
    'API Error: 401 {"type":"error"}',
    "Not logged in",
  ])("detects %s", (text) => expect(isClaudeAuthFailureText(text)).toBe(true));
  it("ignores ordinary errors", () => {
    expect(isClaudeAuthFailureText("Overloaded, try again")).toBe(false);
    // A toolhost 401 (expired turn token) is not the user's plan signing out.
    expect(isClaudeAuthFailureText("rift tool failed: HTTP 401 Unauthorized")).toBe(false);
    expect(isClaudeAuthFailureText(undefined)).toBe(false);
  });
});

describe("parseClaudeLoginUrl (spike: output format)", () => {
  it("finds the URL in plain and ANSI-coloured output", () => {
    expect(parseClaudeLoginUrl("Open https://claude.ai/oauth/authorize?x=1 to sign in")).toBe(
      "https://claude.ai/oauth/authorize?x=1",
    );
    expect(
      parseClaudeLoginUrl("\u001b[36mhttps://claude.com/cai/oauth/authorize?a=b\u001b[39m"),
    ).toBe("https://claude.com/cai/oauth/authorize?a=b");
  });
  it("ignores URLs on other hosts and partial output", () => {
    expect(parseClaudeLoginUrl("see https://evil.example.com/claude.ai")).toBeUndefined();
    expect(parseClaudeLoginUrl("Opening browser...")).toBeUndefined();
  });
});

describe("sanitizeAuthCode", () => {
  it("trims and rejects control characters", () => {
    expect(sanitizeAuthCode("  abcd#efg \n")).toBe("abcd#efg");
    expect(() => sanitizeAuthCode("ab\ncd")).toThrow();
    expect(() => sanitizeAuthCode("")).toThrow();
  });
});

describe("parseClaudeAuthStatus", () => {
  it("does not count API-key or third-party auth as the user's plan", () => {
    expect(
      parseClaudeAuthStatus('{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}'),
    ).toEqual({ signedIn: false });
    expect(
      parseClaudeAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"bedrock"}'),
    ).toEqual({ signedIn: false });
    expect(parseClaudeAuthStatus("not json")).toEqual({ signedIn: false });
  });
});

describe("buildClaudeTurnArgs", () => {
  it("drops denied tools even if they slip into the allowlist", () => {
    const files = new ClaudeArgFiles();
    try {
      const args = buildClaudeTurnArgs(
        {
          turnId: "t",
          prompt: "p",
          mode: "queue",
          cwd: "/w",
          mcp: { url: "https://t.example.test", turnToken: "tok" },
          allowedTools: ["Read", "Bash"],
          maxTurns: 3,
          wallClockMs: 1000,
        },
        files,
        { settingSources: "" },
      );
      expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read");
      expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
      expect(args).not.toContain("--resume");
    } finally {
      files.cleanup();
    }
  });
});

describe("ClaudeArgFiles", () => {
  it("keeps files to the agent by default and opens them to its group when asked (ADR-0016)", () => {
    for (const [groupReadable, dir, file] of [
      [false, 0o700, 0o600],
      [true, 0o750, 0o640],
    ] as const) {
      const files = new ClaudeArgFiles(undefined, groupReadable);
      try {
        const path = files.write("mcp-config.json", "{}");
        expect(statSync(files.directory as string).mode & 0o777).toBe(dir);
        expect(statSync(path).mode & 0o777).toBe(file);
      } finally {
        files.cleanup();
      }
    }
  });
});
