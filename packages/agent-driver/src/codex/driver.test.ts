import { afterEach, describe, expect, it } from "vitest";
import type { DriverEvent } from "../core/events.js";
import type { OneShotRequest, TurnRequest } from "../core/types.js";
import { type FakeCodexHandle, type FakeCodexScript, scriptCodex } from "../testing/fake-codex.js";
import {
  collect,
  FakeRuntime,
  readFixture,
  type SpawnCall,
  waitFor,
} from "../testing/fake-process.js";
import { CodexDriver, type CodexDriverOptions } from "./driver.js";

const success = readFixture(new URL("./fixtures/turn-success.ndjson", import.meta.url));
const unauthorized = readFixture(new URL("./fixtures/turn-unauthorized.ndjson", import.meta.url));

const TOKEN = "turn-token-fixture-456";

function request(turnId: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return {
    turnId,
    prompt: "Add milk to the groceries list",
    mode: "queue",
    cwd: "/workspace/members/u-fixture",
    mcp: { url: "https://toolhost.example.test/mcp", turnToken: TOKEN },
    allowedTools: ["mcp__rift__list_update", "mcp__rift__send_to_user"],
    maxTurns: 8,
    wallClockMs: 60_000,
    ...extra,
  };
}

let drivers: CodexDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.map((d) => d.close()));
  drivers = [];
});

function setup(
  script: FakeCodexScript | ((call: SpawnCall) => void),
  options: Partial<CodexDriverOptions> = {},
) {
  const handles: FakeCodexHandle[] = [];
  const runtime = new FakeRuntime((call) => {
    if (typeof script === "function") script(call);
    else handles.push(scriptCodex(call.child, script));
  });
  const driver = new CodexDriver({
    codexHome: "/workspace/.codex",
    baseEnv: {
      PATH: "/usr/bin",
      HOME: "/home/box",
      OPENAI_API_KEY: "fixture-stray",
      CODEX_API_KEY: "fixture-stray",
    },
    runtime,
    ...options,
  });
  drivers.push(driver);
  return { runtime, driver, handles };
}

function terminals(events: DriverEvent[]): DriverEvent[] {
  return events.filter((e) => e.type === "result" || e.type === "error");
}

describe("CodexDriver.turn", () => {
  it("replays a turn: turnId on every event, one terminal result", async () => {
    const { driver } = setup({ fixture: success });
    const events = await collect(driver.turn(request("t1")));
    expect(events.every((e) => e.turnId === "t1")).toBe(true);
    expect(terminals(events)).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "success", durationMs: 1800 });
    expect(events.map((e) => e.type)).toEqual([
      "session_init",
      "thinking_delta",
      "tool_call",
      "tool_result",
      "warning",
      "text_delta",
      "text_delta",
      "rate_limits",
      "usage",
      "context",
      "raw",
      "result",
    ]);
    expect(events[0]).toMatchObject({ sessionId: "thr-fixture-1" });
    expect(events.find((e) => e.type === "tool_call")).toMatchObject({
      name: "mcp__rift__list_update",
    });
    expect(events.find((e) => e.type === "warning")).toMatchObject({ kind: "retry" });
    expect(events.find((e) => e.type === "rate_limits")).toMatchObject({
      limits: {
        planType: "plus",
        primary: { usedPercent: 12, label: "5h" },
        secondary: { label: "weekly" },
      },
    });
  });

  it("locks the config down per thread and via -c, token only in env (fix 5)", async () => {
    const { driver, runtime, handles } = setup({ fixture: success });
    await collect(driver.turn(request("t1", { model: "gpt-fixture" })));
    const { args, options } = runtime.last();
    expect(args[0]).toBe("app-server");
    expect(args).toContain("features.memories=false");
    expect(args).toContain("features.shell_tool=false");
    expect(args).toContain('mcp_servers.rift.url="https://toolhost.example.test/mcp"');
    expect(args).toContain('mcp_servers.rift.bearer_token_env_var="RIFT_TURN_TOKEN"');
    expect(args).toContain('mcp_servers.rift.enabled_tools=["list_update","send_to_user"]');
    // Waited for, never dropped as a "pending optional" server on a slow first connection.
    expect(args).toContain("mcp_servers.rift.required=true");
    // Rift's policy decides in the toolhost; Codex would otherwise refuse non-read-only tools.
    expect(args).toContain('mcp_servers.rift.default_tools_approval_mode="approve"');
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args.join(" ")).not.toContain(TOKEN);
    expect(options.cwd).toBe("/workspace/members/u-fixture");
    const start = handles[0]?.requests.find((r) => r.method === "thread/start");
    expect(start?.params).toMatchObject({
      cwd: "/workspace/members/u-fixture",
      approvalPolicy: "never",
      sandbox: "read-only",
      model: "gpt-fixture",
      config: expect.objectContaining({ "features.memories": false, web_search: "disabled" }),
    });
    expect(JSON.stringify(handles[0]?.requests)).not.toContain(TOKEN);
  });

  it("builds the env from the allowlist with CODEX_HOME and the turn token (fix 2)", async () => {
    const { driver, runtime } = setup(
      { fixture: success },
      { extraEnv: { CODEX_API_KEY: "fixture-injected" } },
    );
    await collect(driver.turn(request("t1")));
    const env = runtime.last().options.env ?? {};
    expect(env.CODEX_HOME).toBe("/workspace/.codex");
    expect(env.RIFT_TURN_TOKEN).toBe(TOKEN);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.CODEX_API_KEY).toBeUndefined();
  });

  it("can send config only per thread", async () => {
    const { driver, runtime } = setup({ fixture: success }, { configTransport: "thread" });
    await collect(driver.turn(request("t1")));
    expect(runtime.last().args).toEqual(["app-server"]);
  });

  it("resumes the stored thread, falling back to a fresh thread when it has no rollout", async () => {
    const { driver, handles } = setup({
      fixture: success,
      resumeError: "no rollout found for thread id thr-old",
    });
    const events = await collect(driver.turn(request("t1", { resumeId: "thr-old" })));
    expect(handles[0]?.requests.map((r) => r.method)).toEqual(
      expect.arrayContaining(["thread/resume", "thread/start", "turn/start"]),
    );
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "success" });
  });

  it("ends a resumed turn on its own completion, not the previous turn's replayed usage", async () => {
    // Codex 0.162.1 sends the last turn's token usage right after `thread/resume` (live run 2).
    const { driver } = setup({
      fixture: success,
      afterResume: [
        {
          method: "thread/tokenUsage/updated",
          params: {
            threadId: "thr-fixture-1",
            turnId: "turn-from-yesterday",
            tokenUsage: { total: { totalTokens: 10 }, last: { totalTokens: 10 } },
          },
        },
      ],
    });
    const events = await collect(driver.turn(request("t1", { resumeId: "thr-fixture-1" })));
    expect(terminals(events)).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "success" });
  });

  it("passes photos as localImage input after the prompt (ADR-0014)", async () => {
    const { driver, handles } = setup({ fixture: success });
    await collect(driver.turn(request("t1", { images: ["/w/members/u1/inbox/m.jpg"] })));
    const start = handles[0]?.requests.find((r) => r.method === "turn/start");
    expect((start?.params as { input?: unknown[] } | undefined)?.input).toEqual([
      expect.objectContaining({ type: "text" }),
      { type: "localImage", path: "/w/members/u1/inbox/m.jpg" },
    ]);
  });

  it("an app-server crash mid-turn ends the stream with a fatal error (fix 3)", async () => {
    const { driver } = setup({
      fixture: success,
      crashAfterTurnStart: { code: 101, stderr: "panicked at codex-core" },
    });
    const events = await collect(driver.turn(request("t1")));
    expect(terminals(events)).toEqual([
      expect.objectContaining({
        type: "error",
        code: "process_exited",
        fatal: true,
        message: expect.stringContaining("panicked"),
      }),
    ]);
  });

  it("refuses to spawn after a crash loop", async () => {
    const { driver, runtime } = setup(
      { crashAfterTurnStart: { code: 1 } },
      { crashLoop: { maxCrashes: 2 } },
    );
    await collect(driver.turn(request("a")));
    await collect(driver.turn(request("b")));
    expect(await collect(driver.turn(request("c")))).toEqual([
      expect.objectContaining({ code: "crash_loop" }),
    ]);
    expect(runtime.calls).toHaveLength(2);
  });

  it("reports a missing binary as spawn_failed", async () => {
    const { driver } = setup((call) => call.child.failToStart());
    expect(await collect(driver.turn(request("t1")))).toEqual([
      expect.objectContaining({ code: "spawn_failed" }),
    ]);
  });

  it("maps a revoked sign-in to auth_required (fix 6)", async () => {
    const { driver } = setup({ fixture: unauthorized });
    const events = await collect(driver.turn(request("t1")));
    expect(events.slice(-2)).toEqual([
      expect.objectContaining({ type: "auth_required", provider: "codex" }),
      expect.objectContaining({ type: "error", code: "auth_required" }),
    ]);
  });

  it("does not start a turn when Codex is not signed in to a ChatGPT plan", async () => {
    const { driver, handles } = setup({
      account: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
    });
    const events = await collect(driver.turn(request("t1")));
    expect(events.map((e) => e.type)).toEqual(["auth_required", "error"]);
    expect(handles[0]?.requests.some((r) => r.method === "turn/start")).toBe(false);
  });

  it("cancels with turn/interrupt and ends interrupted, without signals (fix 4)", async () => {
    const { driver, runtime, handles } = setup({ fixture: success, stopAfter: 2 });
    const stream = collect(driver.turn(request("t1")));
    await waitFor(() => handles[0]?.requests.some((r) => r.method === "turn/start") === true);
    await new Promise((r) => setTimeout(r, 5));
    await driver.cancel("t1");
    const events = await stream;
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "interrupted", turnId: "t1" });
    expect(handles[0]?.requests.find((r) => r.method === "turn/interrupt")?.params).toEqual({
      threadId: "thr-fixture-1",
      turnId: "turn-codex-1",
    });
    expect(runtime.kills).toEqual([]);
  });

  it("queues a cancel until the Codex turn id is known (fix 4)", async () => {
    const { driver, handles } = setup({ fixture: success, stopAfter: 0, holdTurnStart: true });
    const stream = collect(driver.turn(request("t1")));
    await waitFor(() => handles[0]?.requests.some((r) => r.method === "turn/start") === true);
    const cancelled = driver.cancel("t1");
    await new Promise((r) => setTimeout(r, 5));
    expect(handles[0]?.requests.some((r) => r.method === "turn/interrupt")).toBe(false);
    handles[0]?.releaseTurnStart();
    await cancelled;
    const events = await stream;
    expect(handles[0]?.requests.some((r) => r.method === "turn/interrupt")).toBe(true);
    expect(events.at(-1)).toMatchObject({ subtype: "interrupted" });
  });

  it("kills the process group when the interrupt is ignored", async () => {
    const handles: FakeCodexHandle[] = [];
    const { driver, runtime } = setup(
      (call) => {
        call.child.ignoreSignals.add("SIGTERM");
        handles.push(
          scriptCodex(call.child, { fixture: success, stopAfter: 2, ignoreInterrupt: true }),
        );
        call.child.removeAllListeners("stdin-end");
      },
      { interruptGraceMs: 10 },
    );
    const stream = collect(driver.turn(request("t1")));
    await waitFor(() => handles[0]?.requests.some((r) => r.method === "turn/start") === true);
    await new Promise((r) => setTimeout(r, 5));
    await driver.cancel("t1");
    const events = await stream;
    expect(events.at(-1)).toMatchObject({ subtype: "interrupted" });
    expect(runtime.kills.map((k) => k.signal)).toEqual(["SIGTERM", "SIGKILL"]);
  }, 10_000);

  it("ends with turn_timeout past the wall clock", async () => {
    const { driver } = setup({ fixture: success, stopAfter: 2 });
    const events = await collect(driver.turn(request("t1", { wallClockMs: 30 })));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "turn_timeout" });
  });

  it("surfaces a rejected thread/start as a protocol_error", async () => {
    const { driver } = setup({ startError: "invalid config key mcp_servers.rift.enabled_tools" });
    const events = await collect(driver.turn(request("t1")));
    expect(events.at(-1)).toMatchObject({
      type: "error",
      code: "protocol_error",
      message: expect.stringContaining("invalid config"),
    });
  });
});

describe("CodexDriver auth", () => {
  it("authStart returns the device-code URL and code, and stops the app-server on completion", async () => {
    const { driver, handles, runtime } = setup({});
    await expect(driver.authStart()).resolves.toEqual({
      url: "https://auth.openai.com/codex/device",
      userCode: "ABCD-1234",
    });
    expect(handles[0]?.requests.find((r) => r.method === "account/login/start")?.params).toEqual({
      type: "chatgptDeviceCode",
    });
    expect(runtime.last().child.exited).toBe(false);
    handles[0]?.completeLogin(true);
    await waitFor(() => runtime.last().child.exited);
  });

  it("authCode is not part of the Codex flow", async () => {
    const { driver } = setup({});
    await expect(driver.authCode()).rejects.toMatchObject({ code: "not_supported" });
  });

  it("authStatus returns signedIn and planType only", async () => {
    const { driver } = setup({});
    const status = await driver.authStatus();
    expect(status).toEqual({ signedIn: true, planType: "plus" });
    expect(JSON.stringify(status)).not.toContain("example.com");
  });

  it("authStatus is false for API-key or missing accounts", async () => {
    expect(
      await setup({ account: { account: null, requiresOpenaiAuth: true } }).driver.authStatus(),
    ).toEqual({ signedIn: false });
    expect(
      await setup({
        account: { account: { type: "apiKey" }, requiresOpenaiAuth: false },
      }).driver.authStatus(),
    ).toEqual({
      signedIn: false,
    });
  });

  it("refreshSignIn asks Codex for its own token refresh (shared plans, ADR-0026)", async () => {
    const { driver, handles } = setup({});
    await driver.refreshSignIn();
    expect(handles[0]?.requests.find((r) => r.method === "account/read")?.params).toEqual({
      refreshToken: true,
    });
  });

  it("rateLimits maps account/rateLimits/read", async () => {
    const { driver } = setup({});
    await expect(driver.rateLimits()).resolves.toMatchObject({
      planType: "plus",
      primary: { usedPercent: 5, windowMinutes: 300 },
    });
  });
});

const line = (method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", method, params });
const code = async (d: CodexDriver, req: OneShotRequest) =>
  ((await d.oneShot(req)) as { code?: string }).code;
const done = (status: string, error: unknown = null) =>
  line("turn/completed", { turn: { id: "{{turnId}}", status, error, durationMs: 9 } });
const delta = (text: string) =>
  line("item/agentMessage/delta", { turnId: "{{turnId}}", itemId: "m", delta: text });

describe("CodexDriver.oneShot (ADR-0036 reviewer)", () => {
  const answered = [delta("al"), delta("low"), done("completed")];
  const cwd = "/tmp/rift-args/rift-review-Fx1234"; // the box's empty review folder
  const review = {
    cwd,
    model: "gpt-mini-fixture",
    system: "Sys.",
    prompt: "Step.",
    timeoutMs: 2e3,
  };

  it("runs an ephemeral thread with the caller's instructions, no MCP servers or AGENTS.md", async () => {
    const { driver, runtime, handles } = setup({ fixture: answered });
    expect(await driver.oneShot(review)).toEqual({ ok: true, text: "allow" });
    const { args, options } = runtime.last();
    expect(options.cwd).toBe(cwd);
    const locked = ["mcp_servers={}", "project_doc_max_bytes=0", "features.shell_tool=false"];
    expect(args).toEqual(expect.arrayContaining(locked));
    expect(args.join(" ")).not.toContain("mcp_servers.rift");
    expect(options.env?.["RIFT_TURN_TOKEN"]).toBeUndefined();
    const requests = handles[0]?.requests ?? [];
    expect(requests.map((r) => r.method)).not.toContain("thread/resume");
    expect(requests.find((r) => r.method === "thread/start")?.params).toMatchObject({
      cwd,
      ephemeral: true,
      baseInstructions: "Sys.",
      model: "gpt-mini-fixture",
      sandbox: "read-only",
      config: expect.objectContaining({ mcp_servers: {}, web_search: "disabled" }),
    });
  });

  it("runs while a turn is in flight, without waiting on the turn queue", async () => {
    const { driver, runtime } = setup((call) =>
      scriptCodex(
        call.child,
        call.args.includes("mcp_servers={}")
          ? { fixture: answered }
          : { fixture: success, stopAfter: 2 },
      ),
    );
    const events: DriverEvent[] = [];
    const turn = (async () => {
      for await (const e of driver.turn(request("t1"))) events.push(e);
    })();
    await waitFor(() => events.length > 0);
    expect(await driver.oneShot(review)).toEqual({ ok: true, text: "allow" });
    expect(terminals(events)).toHaveLength(0);
    expect(runtime.calls).toHaveLength(2);
    await driver.cancel("t1");
    await turn;
  });

  it("close() ends a one-shot in flight with failed and kills its app-server", async () => {
    const { driver, runtime, handles } = setup({ holdTurnStart: true });
    const pending = driver.oneShot(review);
    await waitFor(() => handles[0]?.requests.some((r) => r.method === "turn/start") === true);
    const { child } = runtime.last();
    await driver.close();
    expect(await pending).toEqual({ ok: false, code: "failed" });
    expect(runtime.kills).toContainEqual({ pid: -child.pid, signal: "SIGTERM" });
    expect(child.exited).toBe(true);
  });

  it("close() waits for a finished one-shot's app-server to be stopped", async () => {
    // Answers, then lingers after stdin closes: teardown needs the SIGTERM fallback.
    const { driver, runtime } = setup((call) => {
      scriptCodex(call.child, { fixture: answered });
      call.child.removeAllListeners("stdin-end");
    });
    let exitedSeen: boolean | undefined;
    const onExited = () => void (exitedSeen = runtime.last().child.exited);
    expect(await driver.oneShot({ ...review, onExited })).toEqual({ ok: true, text: "allow" });
    const { child } = runtime.last();
    expect(child.exited).toBe(false); // still being stopped
    expect(exitedSeen).toBeUndefined(); // so onExited hasn't been called
    await driver.close();
    expect(exitedSeen).toBe(true); // called once the process was gone, not before
    expect(runtime.kills).toContainEqual({ pid: -child.pid, signal: "SIGTERM" });
    expect(child.exited).toBe(true);
  });

  it("maps timeout, sign-in, usage limit and spawn failure to typed errors", async () => {
    expect(await code(setup({ holdTurnStart: true }).driver, { ...review, timeoutMs: 30 })).toBe(
      "timeout",
    );
    expect(await code(setup({ fixture: unauthorized }).driver, review)).toBe("auth_required");
    const out = setup({ account: { account: null, requiresOpenaiAuth: true } });
    expect(await code(out.driver, review)).toBe("auth_required");
    const limit = { message: "limit", codexErrorInfo: "usageLimitExceeded" };
    expect(await code(setup({ fixture: [done("failed", limit)] }).driver, review)).toBe(
      "usage_limit",
    );
    expect(await code(setup((call) => call.child.failToStart()).driver, review)).toBe(
      "spawn_failed",
    );
  });
});
