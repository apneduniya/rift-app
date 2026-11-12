import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DriverEvent } from "../core/events.js";
import type { OneShotRequest, TurnRequest } from "../core/types.js";
import { scriptClaude, type FakeClaudeScript } from "../testing/fake-claude.js";
import {
  collect,
  FakeRuntime,
  readFixture,
  type SpawnCall,
  waitFor,
} from "../testing/fake-process.js";
import { ClaudeCliDriver, type ClaudeCliDriverOptions } from "./driver.js";

const success = readFixture(new URL("./fixtures/turn-success.ndjson", import.meta.url));
const authFailed = readFixture(new URL("./fixtures/turn-auth-failed.ndjson", import.meta.url));
const maxTurns = readFixture(new URL("./fixtures/turn-max-turns.ndjson", import.meta.url));

const CWD = "/workspace/members/u-fixture";
const TOKEN = "turn-token-fixture-123";
const vars = { sessionId: "sess-fixture-1", cwd: CWD };
const tempDir = mkdtempSync(join(tmpdir(), "rift-agent-driver-test-"));

function request(turnId: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return {
    turnId,
    prompt: "Remind me what's on today",
    mode: "queue",
    cwd: CWD,
    mcp: { url: "https://toolhost.example.test/mcp", turnToken: TOKEN },
    allowedTools: ["Read", "Glob", "Grep", "mcp__rift__send_to_user"],
    maxTurns: 8,
    wallClockMs: 60_000,
    ...extra,
  };
}

let drivers: ClaudeCliDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.map((d) => d.close()));
  drivers = [];
});

function setup(
  script: FakeClaudeScript | ((call: SpawnCall) => void),
  options: Partial<ClaudeCliDriverOptions> = {},
) {
  const runtime = new FakeRuntime((call) => {
    if (typeof script === "function") script(call);
    else scriptClaude(call.child, script);
  });
  const driver = new ClaudeCliDriver({
    configDir: "/workspace/.claude",
    baseEnv: { PATH: "/usr/bin", HOME: "/home/box", ANTHROPIC_API_KEY: "fixture-stray-key" },
    tempDir,
    runtime,
    ...options,
  });
  drivers.push(driver);
  return { runtime, driver };
}

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function terminals(events: DriverEvent[]): DriverEvent[] {
  return events.filter((e) => e.type === "result" || e.type === "error");
}

describe("ClaudeCliDriver.turn", () => {
  it("replays a turn: every event carries turnId and the stream ends in one result", async () => {
    const { driver } = setup({ fixture: success, vars });
    const events = await collect(driver.turn(request("t1")));
    expect(events.every((e) => e.turnId === "t1")).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "result",
      subtype: "success",
      text: "Sent.",
      numTurns: 2,
    });
    expect(terminals(events)).toHaveLength(1);
    expect(events.map((e) => e.type)).toEqual([
      "session_init",
      "thinking_delta",
      "tool_call_start",
      "tool_input_delta",
      "tool_input_delta",
      "tool_call",
      "context",
      "tool_result",
      "rate_limits",
      "text_delta",
      "usage",
      "result",
    ]);
    expect(events[0]).toMatchObject({ sessionId: "sess-fixture-1", cwd: CWD });
    expect(events.find((e) => e.type === "tool_call")).toMatchObject({ input: { text: "Done!" } });
  });

  it("maps rate_limit_event to a rate_limits event (fix 7)", async () => {
    const { driver } = setup({ fixture: success, vars });
    const events = await collect(driver.turn(request("t1")));
    expect(events.find((e) => e.type === "rate_limits")).toMatchObject({
      limits: {
        status: "allowed_warning",
        primary: { usedPercent: 82, windowMinutes: 300, resetsAt: 1791800000 },
      },
    });
  });

  it("spawns one locked-down process per turn (fix 5)", async () => {
    const { driver, runtime } = setup({ fixture: success, vars });
    await collect(driver.turn(request("t1", { resumeId: "sess-prev", model: "sonnet" })));
    const { command, args, options } = runtime.last();
    expect(command).toBe("claude");
    expect(options.cwd).toBe(CWD);
    expect(options.detached).toBe(true);
    expect(args).toEqual(
      expect.arrayContaining([
        "--print",
        "--permission-prompt-tool",
        "stdio",
        "--strict-mcp-config",
      ]),
    );
    expect(argValue(args, "--max-turns")).toBe("8");
    expect(argValue(args, "--disallowedTools")).toBe("Bash,WebFetch,WebSearch");
    expect(argValue(args, "--allowedTools")).toBe("Read,Glob,Grep,mcp__rift__send_to_user");
    expect(argValue(args, "--setting-sources")).toBe("project");
    expect(argValue(args, "--resume")).toBe("sess-prev");
    expect(argValue(args, "--model")).toBe("sonnet");
    expect(args).not.toContain("--dangerously-skip-permissions");
    // The turn token never sits on argv.
    expect(args.join(" ")).not.toContain(TOKEN);
  });

  it("writes the MCP config (rift only, turn token) and settings to 0600 files, removed afterwards", async () => {
    let mcp: unknown;
    let settings: unknown;
    let mode = 0;
    const { driver, runtime } = setup((call) => {
      const mcpFile = argValue(call.args, "--mcp-config") ?? "";
      mcp = JSON.parse(readFileSync(mcpFile, "utf8"));
      settings = JSON.parse(readFileSync(argValue(call.args, "--settings") ?? "", "utf8"));
      mode = statSync(mcpFile).mode & 0o777;
      scriptClaude(call.child, { fixture: success, vars });
    });
    await collect(driver.turn(request("t1")));
    expect(mcp).toEqual({
      mcpServers: {
        rift: {
          type: "http",
          url: "https://toolhost.example.test/mcp",
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    });
    expect(settings).toMatchObject({ autoMemoryEnabled: false });
    const deny = (settings as { permissions: { deny: string[] } }).permissions.deny;
    expect(deny.slice(0, 3)).toEqual(["Bash", "WebFetch", "WebSearch"]);
    expect(mode).toBe(0o600);
    await waitFor(() => !existsSync(argValue(runtime.last().args, "--mcp-config") ?? ""));
  });

  it("denies file tools on the sign-in dir, the token file dir and extra folders (ADR §1a)", async () => {
    let deny: string[] = [];
    let argDir = "";
    const { driver, runtime } = setup(
      (call) => {
        const settingsFile = argValue(call.args, "--settings") ?? "";
        argDir = settingsFile.slice(0, settingsFile.lastIndexOf("/"));
        const parsed = JSON.parse(readFileSync(settingsFile, "utf8")) as {
          permissions: { deny: string[] };
        };
        deny = parsed.permissions.deny;
        scriptClaude(call.child, { fixture: success, vars });
      },
      { extraDenyPaths: ["/workspace/members/u-other"] },
    );
    await collect(
      driver.turn({ ...request("t1"), denyPaths: ["/workspace/accounts", "/workspace/groups/g1"] }),
    );
    expect(deny).toEqual(
      expect.arrayContaining([
        "Read(//workspace/.claude/**)",
        "Grep(//workspace/.claude/**)",
        "Edit(//workspace/.claude/**)",
        `Read(/${argDir}/**)`,
        `Glob(/${argDir}/**)`,
        "Read(//workspace/members/u-other/**)",
        "Read(//workspace/accounts/**)",
        "Grep(//workspace/groups/g1/**)",
      ]),
    );
    // Cleanup runs once the process is gone, just after the terminal event.
    await waitFor(() => !existsSync(argValue(runtime.last().args, "--mcp-config") ?? ""));
  });

  it("builds the env from the allowlist with the config dir and memory off (fix 2)", async () => {
    const { driver, runtime } = setup(
      { fixture: success, vars },
      { extraEnv: { ANTHROPIC_API_KEY: "fixture-injected" } },
    );
    await collect(driver.turn(request("t1")));
    const env = runtime.last().options.env ?? {};
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe("/workspace/.claude");
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(env.PATH).toBe("/usr/bin");
  });

  it("sends initialize, then the prompt, then closes stdin after the result", async () => {
    const { driver, runtime } = setup({ fixture: success, vars });
    await collect(driver.turn(request("t1")));
    const sent = runtime.last().child.stdinJson();
    expect(sent[0]).toMatchObject({ type: "control_request", request: { subtype: "initialize" } });
    expect(sent[1]).toMatchObject({
      type: "user",
      message: { role: "user", content: "Remind me what's on today" },
    });
    await waitFor(() => runtime.last().child.stdinEnded);
  });

  it("maps an expired sign-in to auth_required, then a terminal auth_required error (fix 6)", async () => {
    const { driver } = setup({ fixture: authFailed, vars });
    const events = await collect(driver.turn(request("t1")));
    const tail = events.slice(-2);
    expect(tail).toEqual([
      expect.objectContaining({ type: "auth_required", provider: "claude", turnId: "t1" }),
      expect.objectContaining({ type: "error", code: "auth_required", turnId: "t1" }),
    ]);
    expect(terminals(events)).toHaveLength(1);
  });

  it("maps a not-logged-in exit (stderr) to auth_required", async () => {
    const { driver } = setup({
      crashWith: { code: 1, stderr: "Invalid API key · Please run /login\n" },
    });
    const events = await collect(driver.turn(request("t1")));
    expect(events.map((e) => e.type)).toEqual(["auth_required", "error"]);
  });

  it("reports max-turns as an error result, not a crash", async () => {
    const { driver } = setup({ fixture: maxTurns, vars });
    const events = await collect(driver.turn(request("t1")));
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "error", isError: true });
    expect(events.at(-1)).toMatchObject({
      text: expect.stringContaining("maximum number of turns"),
    });
  });

  it("ends a crashed turn with a fatal process_exited carrying a bounded stderr tail (fix 7)", async () => {
    const { driver } = setup({
      crashWith: { code: 1, stderr: `${"x".repeat(100_000)}\nsegfault in tool` },
    });
    const events = await collect(driver.turn(request("t1")));
    expect(events).toHaveLength(1);
    const [err] = events;
    expect(err).toMatchObject({ type: "error", code: "process_exited", fatal: true });
    expect(err?.type === "error" && err.message.length < 400).toBe(true);
    expect(err?.type === "error" && err.message.endsWith("segfault in tool")).toBe(true);
  });

  it("stops spawning after repeated crashes (crash-loop guard)", async () => {
    const { driver, runtime } = setup(
      { crashWith: { code: 1 } },
      { crashLoop: { maxCrashes: 2, cooldownMs: 60_000 } },
    );
    await collect(driver.turn(request("a")));
    await collect(driver.turn(request("b")));
    const events = await collect(driver.turn(request("c")));
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "crash_loop" })]);
    expect(runtime.calls).toHaveLength(2);
  });

  it("reports a binary that cannot start as spawn_failed", async () => {
    const { driver } = setup((call) => call.child.failToStart());
    const events = await collect(driver.turn(request("t1")));
    expect(events).toEqual([
      expect.objectContaining({ type: "error", code: "spawn_failed", fatal: true }),
    ]);
  });

  it("cancels through the interrupt control request, without signals (fix 4)", async () => {
    const { driver, runtime } = setup({ fixture: success, vars, stopAfter: 3 });
    const stream = collect(driver.turn(request("t1")));
    await waitFor(() => runtime.calls.length === 1 && runtime.last().child.stdinLines.length >= 2);
    await driver.cancel("t1");
    const events = await stream;
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "interrupted", turnId: "t1" });
    expect(terminals(events)).toHaveLength(1);
    expect(
      runtime
        .last()
        .child.stdinJson()
        .some((m) => JSON.stringify(m).includes('"interrupt"')),
    ).toBe(true);
    expect(runtime.kills).toEqual([]);
  });

  it("falls back to SIGTERM then SIGKILL on the process group when interrupt is ignored", async () => {
    const { driver, runtime } = setup(
      (call) => {
        call.child.ignoreSignals.add("SIGTERM");
        scriptClaude(call.child, {
          fixture: success,
          vars,
          stopAfter: 3,
          ignoreInterrupt: true,
          ignoreStdinEnd: true,
        });
      },
      { interruptGraceMs: 10 },
    );
    const stream = collect(driver.turn(request("t1")));
    await waitFor(() => runtime.calls.length === 1 && runtime.last().child.stdinLines.length >= 2);
    await driver.cancel("t1");
    const events = await stream;
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "interrupted" });
    const pid = runtime.last().child.pid;
    expect(runtime.kills).toEqual([
      { pid: -pid, signal: "SIGTERM" },
      { pid: -pid, signal: "SIGKILL" },
    ]);
  }, 10_000);

  it("ends a turn past its wall-clock budget with turn_timeout", async () => {
    const { driver } = setup({ fixture: success, vars, stopAfter: 3 });
    const events = await collect(driver.turn(request("t1", { wallClockMs: 30 })));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "turn_timeout" });
  });

  it("steer interrupts the running turn and runs the new one next", async () => {
    let n = 0;
    const { driver, runtime } = setup((call) => {
      scriptClaude(
        call.child,
        n++ === 0 ? { fixture: success, vars, stopAfter: 3 } : { fixture: success, vars },
      );
    });
    const first = collect(driver.turn(request("a")));
    await waitFor(() => runtime.calls.length === 1 && runtime.last().child.stdinLines.length >= 2);
    const second = await collect(driver.turn(request("b", { mode: "steer" })));
    expect((await first).at(-1)).toMatchObject({ subtype: "interrupted", turnId: "a" });
    expect(second.at(-1)).toMatchObject({ subtype: "success", turnId: "b" });
  });

  it("denies permission prompts, Bash first of all", async () => {
    const { driver, runtime } = setup({ fixture: success, vars, stopAfter: 1 });
    const stream = collect(driver.turn(request("t1", { wallClockMs: 200 })));
    await waitFor(() => runtime.calls.length === 1 && runtime.last().child.stdinLines.length >= 2);
    const child = runtime.last().child;
    child.writeLine({
      type: "control_request",
      request_id: "perm-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "ls" },
        tool_use_id: "toolu_b",
      },
    });
    child.writeLine({
      type: "control_request",
      request_id: "perm-2",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: { file_path: "/etc/x" },
        tool_use_id: "toolu_w",
      },
    });
    await waitFor(() => child.stdinJson().filter((m) => m.type === "control_response").length >= 2);
    const responses = child.stdinJson().filter((m) => m.type === "control_response");
    expect(responses).toEqual([
      expect.objectContaining({
        response: expect.objectContaining({
          request_id: "perm-1",
          response: expect.objectContaining({ behavior: "deny" }),
        }),
      }),
      expect.objectContaining({
        response: expect.objectContaining({
          request_id: "perm-2",
          response: expect.objectContaining({ behavior: "deny" }),
        }),
      }),
    ]);
    await driver.cancel("t1");
    await stream;
  });
});

describe("ClaudeCliDriver auth (fix 1)", () => {
  const LOGIN_OUTPUT =
    "Browser didn't open? Use the url below to sign in (c to copy)\n\n" +
    "\u001b[2mhttps://claude.ai/oauth/authorize?code=true&client_id=fixture&state=abc\u001b[0m\n\n" +
    "Paste code here if prompted > ";

  function loginRuntime(exitCode = 0) {
    return (call: SpawnCall) => {
      if (call.args[0] !== "auth") return;
      call.child.stdout.write(LOGIN_OUTPUT);
      call.child.on("stdin-line", () => call.child.exit(exitCode));
    };
  }

  it("authStart runs `claude auth login --claudeai` with pipes and returns the URL", async () => {
    const { driver, runtime } = setup(loginRuntime());
    await expect(driver.authStart()).resolves.toEqual({
      url: "https://claude.ai/oauth/authorize?code=true&client_id=fixture&state=abc",
    });
    const call = runtime.last();
    expect(call.args).toEqual(["auth", "login", "--claudeai"]);
    expect(call.options.stdio).toEqual(["pipe", "pipe", "pipe"]);
    expect(call.options.env?.CLAUDE_CONFIG_DIR).toBe("/workspace/.claude");
    expect(call.options.env?.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("authCode writes the pasted code to the CLI's stdin and resolves on exit 0", async () => {
    const { driver, runtime } = setup(loginRuntime(0));
    await driver.authStart();
    await driver.authCode("  fixture-code#state  ");
    expect(runtime.last().child.stdinLines).toEqual(["fixture-code#state"]);
    expect(runtime.calls.some((c) => c.args.includes("setup-token"))).toBe(false);
  });

  it("authCode rejects when the CLI does not accept the code", async () => {
    const { driver } = setup(loginRuntime(1));
    await driver.authStart();
    await expect(driver.authCode("bad-code")).rejects.toMatchObject({ code: "login_failed" });
  });

  it("authCode rejects without a sign-in in progress, and rejects malformed codes", async () => {
    const { driver } = setup(loginRuntime());
    await expect(driver.authCode("abcd")).rejects.toMatchObject({ code: "no_login" });
    await driver.authStart();
    await expect(driver.authCode("abc\ndef")).rejects.toMatchObject({ code: "invalid_code" });
  });

  it("authStart fails cleanly when the CLI exits without a link", async () => {
    const { driver } = setup((call) => call.child.exit(1));
    await expect(driver.authStart()).rejects.toMatchObject({ code: "login_failed" });
  });

  it("authStatus returns only signedIn and planType, never the email", async () => {
    const { driver, runtime } = setup((call) => {
      call.child.writeLine(
        JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          apiProvider: "firstParty",
          email: "user@example.com",
          orgName: "Example Org",
          subscriptionType: "max",
        }),
      );
      call.child.exit(0);
    });
    const status = await driver.authStatus();
    expect(status).toEqual({ signedIn: true, planType: "max" });
    expect(JSON.stringify(status)).not.toContain("example.com");
    expect(runtime.last().args).toEqual(["auth", "status", "--json"]);
  });

  it("authStatus treats exit 1 with signed-out JSON as signed out", async () => {
    const { driver } = setup((call) => {
      call.child.writeLine('{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}');
      call.child.exit(1);
    });
    await expect(driver.authStatus()).resolves.toEqual({ signedIn: false });
  });

  it("rateLimits reads get_usage over the control protocol", async () => {
    const { driver } = setup({
      usage: {
        subscription_type: "pro",
        rate_limits: {
          five_hour: { utilization: 41, resets_at: "2026-10-12T05:00:00Z" },
          seven_day: null,
        },
      },
    });
    await expect(driver.rateLimits()).resolves.toMatchObject({
      planType: "pro",
      primary: { usedPercent: 41, windowMinutes: 300, label: "5h" },
    });
  });

  it("health reports the CLI version against the pin", async () => {
    const { driver } = setup((call) => {
      call.child.writeLine("2.1.296 (Claude Code)");
      call.child.exit(0);
    });
    await expect(driver.health()).resolves.toMatchObject({
      ok: true,
      cliVersion: "2.1.296",
      versionMatches: true,
    });
  });
});

const read = (call: SpawnCall, flag: string) =>
  readFileSync(argValue(call.args, flag) ?? "", "utf8");
const code = async (d: ClaudeCliDriver, req: OneShotRequest) =>
  ((await d.oneShot(req)) as { code?: string }).code;

describe("ClaudeCliDriver.oneShot (ADR-0036 reviewer)", () => {
  const answer = JSON.stringify({ type: "result", subtype: "success", result: "allow" });
  const dir = "/tmp/rift-args/rift-review-Fx1234"; // the box's empty review folder
  const review = { cwd: dir, model: "haiku", system: "Sys.", prompt: "Step.", timeoutMs: 2_000 };

  it("runs a fresh, tool-less, one-turn process with no MCP servers", async () => {
    const files: string[] = [];
    const { driver, runtime } = setup((call) => {
      for (const f of ["--system-prompt-file", "--mcp-config", "--settings"])
        files.push(read(call, f));
      scriptClaude(call.child, { fixture: [answer] });
    });
    const out = await driver.oneShot({ ...review, denyPaths: ["/w/members/u2"] });
    expect(out).toEqual({ ok: true, text: "allow" });
    const { args, child, options } = runtime.last();
    expect(options.cwd).toBe(dir);
    // No CLAUDE.md, settings or memory from anywhere the agent could write.
    expect(options.env).toMatchObject({
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    });
    expect(argValue(args, "--max-turns")).toBe("1");
    expect(argValue(args, "--tools")).toBe("");
    expect(argValue(args, "--setting-sources")).toBe("");
    expect(argValue(args, "--model")).toBe("haiku");
    expect(args).toEqual(
      expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence"]),
    );
    expect(args.filter((a) => a === "--resume" || a === "--allowedTools")).toEqual([]);
    expect(files.slice(0, 2)).toEqual(["Sys.", '{"mcpServers":{}}']);
    expect(files[2]).toContain("Read(//w/members/u2/**)");
    expect(child.stdinJson().find((m) => m.type === "user")).toMatchObject({
      message: { content: "Step." },
    });
  });

  it("runs while a turn is in flight, without waiting on the turn queue", async () => {
    const { driver, runtime } = setup((call) =>
      scriptClaude(
        call.child,
        call.args.includes("--tools")
          ? { fixture: [answer] }
          : { fixture: success, vars, stopAfter: 3 },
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

  it("close() ends a one-shot in flight with failed, kills its process and removes its files", async () => {
    const { driver, runtime } = setup({ fixture: [], ignoreStdinEnd: true });
    const pending = driver.oneShot(review);
    await waitFor(() => runtime.calls[0]?.child.stdinLines.length === 2); // initialize, user
    const { args, child } = runtime.last();
    const filesDir = dirname(argValue(args, "--settings") ?? "");
    expect(existsSync(filesDir)).toBe(true);
    await driver.close();
    expect(await pending).toEqual({ ok: false, code: "failed" });
    expect(runtime.kills).toContainEqual({ pid: -child.pid, signal: "SIGTERM" });
    expect(child.exited).toBe(true);
    expect(existsSync(filesDir)).toBe(false);
  });

  it("close() waits for a finished one-shot's process to be stopped and its files removed", async () => {
    // Answers, then lingers after stdin closes: teardown needs the SIGTERM fallback.
    const { driver, runtime } = setup({ fixture: [answer], ignoreStdinEnd: true });
    let exitedSeen: boolean | undefined;
    const onExited = () => void (exitedSeen = runtime.last().child.exited);
    expect(await driver.oneShot({ ...review, onExited })).toEqual({ ok: true, text: "allow" });
    const { args, child } = runtime.last();
    const filesDir = dirname(argValue(args, "--settings") ?? "");
    expect(child.exited).toBe(false); // still being stopped
    expect(exitedSeen).toBeUndefined(); // so onExited hasn't been called
    await driver.close();
    expect(exitedSeen).toBe(true); // called once the process was gone, not before
    expect(runtime.kills).toContainEqual({ pid: -child.pid, signal: "SIGTERM" });
    expect(child.exited).toBe(true);
    expect(existsSync(filesDir)).toBe(false);
  });

  it("maps timeout, sign-in, usage limit, crash and spawn failure to typed errors", async () => {
    const slow = setup({ fixture: [], ignoreStdinEnd: true });
    expect(await code(slow.driver, { ...review, timeoutMs: 30 })).toBe("timeout");
    await waitFor(() => slow.runtime.last().child.exited);
    expect(await code(setup({ fixture: authFailed, vars }).driver, review)).toBe("auth_required");
    const limit = [
      JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }),
      JSON.stringify({ type: "result", subtype: "success", is_error: true }),
    ];
    expect(await code(setup({ fixture: limit }).driver, review)).toBe("usage_limit");
    expect(await code(setup({ crashWith: { code: 1 } }).driver, review)).toBe("failed");
    expect(await code(setup((call) => call.child.failToStart()).driver, review)).toBe(
      "spawn_failed",
    );
  });
});
