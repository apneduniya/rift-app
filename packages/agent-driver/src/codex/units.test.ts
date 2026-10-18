import { describe, expect, it } from "vitest";
import { denyAll } from "../core/permissions.js";
import { handleCodexServerRequest } from "./approvals.js";
import {
  codexErrorCode,
  decodeCodexNotification,
  isCodexAuthError,
  isCodexUsageLimit,
  mapRateLimits,
  windowLabel,
} from "./normalize.js";
import { codexConfigArgs } from "./options.js";

function completedWith(status: string) {
  return decodeCodexNotification("turn/completed", {
    turn: {
      id: "u",
      status,
      error:
        status === "failed"
          ? { message: "boom", codexErrorInfo: "other", additionalDetails: null }
          : null,
      durationMs: 5,
    },
  });
}

describe("decodeCodexNotification (ported from rocky-proxy normalize tests)", () => {
  it("maps deltas", () => {
    expect(
      decodeCodexNotification("item/agentMessage/delta", { turnId: "x", delta: "hi" }),
    ).toEqual({
      codexTurnId: "x",
      events: [{ type: "text_delta", text: "hi" }],
    });
    expect(decodeCodexNotification("item/reasoning/summaryPartAdded", {}).events).toEqual([
      { type: "thinking_delta", text: "\n\n" },
    ]);
  });

  it("maps a shell command to tool_call / tool_result with exit status", () => {
    const item = {
      type: "commandExecution",
      id: "c1",
      command: "ls",
      cwd: "/w",
      status: "completed",
      aggregatedOutput: "a\n",
      exitCode: 2,
      durationMs: 9,
    };
    expect(decodeCodexNotification("item/started", { item }).events).toEqual([
      { type: "tool_call", id: "c1", name: "shell", input: { command: "ls", cwd: "/w" } },
    ]);
    expect(decodeCodexNotification("item/completed", { item }).events).toEqual([
      { type: "tool_result", id: "c1", output: "a\n", isError: true, durationMs: 9 },
    ]);
  });

  it("maps turn/completed statuses", () => {
    expect(completedWith("completed").result).toMatchObject({ subtype: "success", isError: false });
    expect(completedWith("failed").result).toMatchObject({ subtype: "error", text: "boom" });
    expect(completedWith("interrupted").result).toMatchObject({ subtype: "interrupted" });
    expect(completedWith("completed").codexTurnId).toBe("u");
  });

  it("learns the Codex turn id from turn/started", () => {
    expect(
      decodeCodexNotification("turn/started", { threadId: "t", turn: { id: "u1" } }).codexTurnId,
    ).toBe("u1");
  });

  it("treats account/updated without auth as a lost sign-in", () => {
    expect(
      decodeCodexNotification("account/updated", { authMode: null, planType: null }).authFailed,
    ).toBe(true);
    expect(
      decodeCodexNotification("account/updated", { authMode: "chatgpt", planType: "plus" })
        .authFailed,
    ).toBe(false);
  });

  it("passes unknown notifications through as raw", () => {
    expect(decodeCodexNotification("thread/new-thing", { a: 1 }).events).toEqual([
      { type: "raw", provider: "codex", data: { method: "thread/new-thing", params: { a: 1 } } },
    ]);
  });
});

describe("codex errors", () => {
  it("reads string and object error variants", () => {
    expect(codexErrorCode("unauthorized")).toEqual({ code: "unauthorized" });
    expect(codexErrorCode({ responseStreamConnectionFailed: { httpStatusCode: 401 } })).toEqual({
      code: "responseStreamConnectionFailed",
      status: 401,
    });
    expect(codexErrorCode(null)).toEqual({});
  });
  it("detects auth errors by code or HTTP 401", () => {
    expect(
      isCodexAuthError({ message: "", codexErrorInfo: "unauthorized", additionalDetails: null }),
    ).toBe(true);
    expect(
      isCodexAuthError({
        message: "",
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
        additionalDetails: null,
      }),
    ).toBe(true);
    expect(
      isCodexAuthError({
        message: "",
        codexErrorInfo: "usageLimitExceeded",
        additionalDetails: null,
      }),
    ).toBe(false);
  });
});

describe("rate limits (ported from rocky-proxy auth tests)", () => {
  it("labels windows", () => {
    expect(windowLabel(300, "x")).toBe("5h");
    expect(windowLabel(10_080, "x")).toBe("weekly");
    expect(windowLabel(1_440, "x")).toBe("1d");
    expect(windowLabel(null, "fallback")).toBe("fallback");
  });
  it("maps a snapshot", () => {
    expect(
      mapRateLimits({
        primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 10 },
        secondary: null,
        credits: { hasCredits: true, unlimited: false, balance: null },
        planType: "pro",
      }),
    ).toEqual({
      primary: { usedPercent: 1, windowMinutes: 300, resetsAt: 10, label: "5h" },
      secondary: undefined,
      credits: { hasCredits: true, unlimited: false, balance: undefined },
      planType: "pro",
    });
  });
});

describe("handleCodexServerRequest (ported from rocky-proxy approvals tests)", () => {
  it("declines command and patch approvals by default", async () => {
    await expect(
      handleCodexServerRequest(
        "item/commandExecution/requestApproval",
        { itemId: "i", command: "rm -rf /" },
        denyAll,
      ),
    ).resolves.toEqual({ decision: "decline" });
    await expect(
      handleCodexServerRequest("item/fileChange/requestApproval", { itemId: "i" }, denyAll),
    ).resolves.toEqual({ decision: "decline" });
    await expect(handleCodexServerRequest("execCommandApproval", {}, denyAll)).resolves.toEqual({
      decision: "denied",
    });
  });
  it("never grants an escalation, even when the handler allows everything", async () => {
    await expect(
      handleCodexServerRequest(
        "item/permissions/requestApproval",
        { itemId: "i", permissions: { network: {} } },
        () => ({ behavior: "allow" }),
      ),
    ).resolves.toEqual({ permissions: {}, scope: "turn" });
  });
  it("answers user-input, elicitation and dynamic tools without hanging", async () => {
    await expect(
      handleCodexServerRequest("item/tool/requestUserInput", {}, denyAll),
    ).resolves.toEqual({ answers: {} });
    await expect(
      handleCodexServerRequest("mcpServer/elicitation/request", {}, denyAll),
    ).resolves.toMatchObject({ action: "decline" });
    await expect(handleCodexServerRequest("item/tool/call", {}, denyAll)).resolves.toMatchObject({
      success: false,
    });
  });
  it("refuses token refresh and unknown methods", async () => {
    await expect(
      handleCodexServerRequest("account/chatgptAuthTokens/refresh", {}, denyAll),
    ).rejects.toThrow();
    await expect(handleCodexServerRequest("something/new", {}, denyAll)).rejects.toThrow(
      "Unhandled",
    );
  });
});

describe("codexConfigArgs", () => {
  it("emits TOML values", () => {
    expect(codexConfigArgs({ a: true, "b.c": "x", d: ["y", "z"] })).toEqual([
      "-c",
      "a=true",
      "-c",
      'b.c="x"',
      "-c",
      'd=["y","z"]',
    ]);
  });
});

describe("Codex usage limit (ADR-0005: fall back to the other plan)", () => {
  const limit = {
    message: "You've hit your usage limit. Try again at 3:04 PM.",
    codexErrorInfo: "usageLimitExceeded",
    additionalDetails: null,
  };
  const rejected = { type: "rate_limits", limits: { status: "rejected" } };

  it("an error notification also reports the plan as rejected", () => {
    const d = decodeCodexNotification("error", { turnId: "t1", willRetry: false, error: limit });
    expect(d.events).toEqual([expect.objectContaining({ type: "warning" }), rejected]);
    expect(d.authFailed).toBeUndefined();
  });

  it("a turn that failed on it reports the plan as rejected before its result", () => {
    const d = decodeCodexNotification("turn/completed", {
      turn: { id: "t1", status: "failed", error: limit, durationMs: 5 },
    });
    expect(d.events).toEqual([rejected]);
    expect(d.result).toMatchObject({ subtype: "error" });
  });

  it("other errors don't, and the variant's spellings are all recognised", () => {
    const other = decodeCodexNotification("error", {
      turnId: "t1",
      willRetry: true,
      error: { message: "Reconnecting", codexErrorInfo: "other", additionalDetails: null },
    });
    expect(other.events.some((e) => e.type === "rate_limits")).toBe(false);
    expect(completedWith("failed").events).toEqual([]);
    for (const info of ["usage_limit_exceeded", { usageLimitExceeded: { httpStatusCode: 429 } }])
      expect(
        isCodexUsageLimit({ message: "", codexErrorInfo: info, additionalDetails: null }),
      ).toBe(true);
    expect(isCodexUsageLimit(null)).toBe(false);
  });
});
