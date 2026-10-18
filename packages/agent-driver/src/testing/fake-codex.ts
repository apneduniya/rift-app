/**
 * A scripted stand-in for `codex app-server`: answers JSON-RPC requests by method and replays an
 * NDJSON notification fixture after `turn/start`.
 */
import type { FakeChild } from "./fake-process.js";

export interface FakeCodexScript {
  fixture?: string[] | undefined;
  threadId?: string | undefined;
  codexTurnId?: string | undefined;
  /** `account/read` result. Default: a signed-in ChatGPT plus account. */
  account?: unknown;
  /** Replay only the first N fixture lines (a turn still running). */
  stopAfter?: number | undefined;
  /** Hold the `turn/start` response until `releaseTurnStart()` (to test an early cancel). */
  holdTurnStart?: boolean | undefined;
  /** Exit with this code right after `turn/start`. */
  crashAfterTurnStart?: { code: number; stderr?: string | undefined } | undefined;
  /** Ignore `turn/interrupt`. */
  ignoreInterrupt?: boolean | undefined;
  /** Error message for `thread/resume`. */
  resumeError?: string | undefined;
  /** Notifications sent right after the `thread/resume` reply (Codex replays the last usage). */
  afterResume?: Array<{ method: string; params: unknown }> | undefined;
  /** Error message for `thread/start`. */
  startError?: string | undefined;
  rateLimits?: unknown;
}

export interface FakeCodexHandle {
  requests: Array<{ method: string; params: unknown }>;
  releaseTurnStart(): void;
  completeLogin(success: boolean): void;
}

export function scriptCodex(child: FakeChild, script: FakeCodexScript): FakeCodexHandle {
  const threadId = script.threadId ?? "thr-fixture-1";
  const turnId = script.codexTurnId ?? "turn-codex-1";
  const requests: Array<{ method: string; params: unknown }> = [];
  let pendingTurnStart: (() => void) | undefined;
  let loginId: string | undefined;

  const reply = (id: unknown, result: unknown): void =>
    child.writeLine({ jsonrpc: "2.0", id, result });
  const fail = (id: unknown, message: string): void =>
    child.writeLine({ jsonrpc: "2.0", id, error: { code: -32000, message } });
  const notify = (method: string, params: unknown): void =>
    child.writeLine({ jsonrpc: "2.0", method, params });

  const replay = (): void => {
    const lines = script.fixture ?? [];
    child.replay(script.stopAfter === undefined ? lines : lines.slice(0, script.stopAfter), {
      threadId,
      turnId,
    });
  };

  child.on("stdin-line", (line: string) => {
    const msg = JSON.parse(line) as { id?: unknown; method?: string; params?: unknown };
    if (msg.method === undefined) return; // A reply to a server request.
    requests.push({ method: msg.method, params: msg.params });
    if (msg.id === undefined) return; // Notification (initialized).
    switch (msg.method) {
      case "initialize":
        reply(msg.id, { userAgent: "codex-fixture" });
        return;
      case "account/read":
        reply(
          msg.id,
          script.account ?? {
            account: { type: "chatgpt", email: "user@example.com", planType: "plus" },
            requiresOpenaiAuth: true,
          },
        );
        return;
      case "thread/start":
        if (script.startError) fail(msg.id, script.startError);
        else
          reply(msg.id, { thread: { id: threadId, cwd: "/w" }, model: "gpt-fixture", cwd: "/w" });
        return;
      case "thread/resume":
        if (script.resumeError) fail(msg.id, script.resumeError);
        else {
          reply(msg.id, { thread: { id: threadId, cwd: "/w" }, model: "gpt-fixture", cwd: "/w" });
          for (const n of script.afterResume ?? []) notify(n.method, n.params);
        }
        return;
      case "turn/start": {
        const respond = (): void => {
          reply(msg.id, {
            turn: { id: turnId, status: "inProgress", error: null, durationMs: null },
          });
          if (script.crashAfterTurnStart) {
            if (script.crashAfterTurnStart.stderr)
              child.writeStderr(script.crashAfterTurnStart.stderr);
            child.exit(script.crashAfterTurnStart.code);
            return;
          }
          replay();
        };
        if (script.holdTurnStart) pendingTurnStart = respond;
        else respond();
        return;
      }
      case "turn/interrupt":
        reply(msg.id, {});
        if (!script.ignoreInterrupt) {
          notify("turn/completed", {
            threadId,
            turn: { id: turnId, status: "interrupted", error: null, durationMs: 10 },
          });
        }
        return;
      case "account/login/start":
        loginId = "login-fixture-1";
        reply(msg.id, {
          type: "chatgptDeviceCode",
          loginId,
          verificationUrl: "https://auth.openai.com/codex/device",
          userCode: "ABCD-1234",
        });
        return;
      case "account/rateLimits/read":
        reply(
          msg.id,
          script.rateLimits ?? {
            rateLimits: {
              primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: null },
              secondary: null,
              credits: null,
              planType: "plus",
            },
          },
        );
        return;
      default:
        fail(msg.id, `unknown method ${msg.method}`);
    }
  });
  child.on("stdin-end", () => child.exit(0));

  return {
    requests,
    releaseTurnStart: () => pendingTurnStart?.(),
    completeLogin: (success) =>
      notify("account/login/completed", {
        loginId: loginId ?? null,
        success,
        error: success ? null : "denied",
      }),
  };
}
