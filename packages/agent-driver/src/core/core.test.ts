import { describe, expect, it } from "vitest";
import { FakeRuntime } from "../testing/fake-process.js";
import { AsyncQueue } from "./async-queue.js";
import { buildContextWindow } from "./context.js";
import { CrashLoopGuard } from "./crash-guard.js";
import { buildChildEnv, claudeEnv, codexEnv, STRIPPED_ENV } from "./env.js";
import { checkCliHealth } from "./health.js";
import { isDeniedTool } from "./policy.js";
import { execCli, parseVersion, terminate } from "./process.js";
import { TextRingBuffer } from "./ring-buffer.js";

describe("AsyncQueue (from rocky-proxy)", () => {
  it("delivers pushed values in order, then ends on close", async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.push(2);
    q.close();
    const out: number[] = [];
    for await (const v of q) out.push(v);
    expect(out).toEqual([1, 2]);
  });

  it("wakes a waiting consumer", async () => {
    const q = new AsyncQueue<string>();
    const iter = q[Symbol.asyncIterator]();
    const next = iter.next();
    q.push("x");
    expect(await next).toEqual({ value: "x", done: false });
  });

  it("rejects the consumer on fail", async () => {
    const q = new AsyncQueue<string>();
    q.fail(new Error("boom"));
    await expect(q[Symbol.asyncIterator]().next()).rejects.toThrow("boom");
  });

  it("ignores pushes after close", async () => {
    const q = new AsyncQueue<number>();
    q.close();
    q.push(1);
    expect(await q[Symbol.asyncIterator]().next()).toEqual({ value: undefined, done: true });
  });
});

describe("buildContextWindow (from rocky-proxy)", () => {
  it("prefers the reported window", () => {
    expect(buildContextWindow(50_000, { reportedWindow: 100_000 })).toEqual({
      usedTokens: 50_000,
      maxTokens: 100_000,
      usedPercent: 50,
    });
  });
  it("falls back by model id and ignores empty usage", () => {
    expect(buildContextWindow(27_200, { model: "gpt-5-codex" })?.maxTokens).toBe(272_000);
    expect(buildContextWindow(0)).toBeUndefined();
  });
});

describe("child env (fix 2)", () => {
  const base = {
    PATH: "/usr/bin",
    HOME: "/home/box",
    LC_ALL: "C.UTF-8",
    HTTPS_PROXY: "http://egress:3128",
    ANTHROPIC_API_KEY: "fixture-anthropic",
    OPENAI_API_KEY: "fixture-openai",
    CODEX_API_KEY: "codex-fixture",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-fixture",
    DATABASE_URL: "postgres://not-for-the-cli",
    AWS_SECRET_ACCESS_KEY: "aws-fixture",
  };

  it("inherits only allowlisted variables", () => {
    const env = buildChildEnv({ base });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/box",
      LC_ALL: "C.UTF-8",
      HTTPS_PROXY: "http://egress:3128",
    });
  });

  it("strips provider keys even when the caller passes them as extras", () => {
    const env = buildChildEnv({
      base,
      extra: {
        ANTHROPIC_API_KEY: "sneaky",
        OPENAI_API_KEY: "sneaky",
        CODEX_API_KEY: "sneaky",
        FOO: "1",
      },
    });
    for (const key of STRIPPED_ENV) expect(env[key]).toBeUndefined();
    expect(env.FOO).toBe("1");
  });

  it("sets CLAUDE_CONFIG_DIR and turns auto-memory and auto-update off", () => {
    const env = claudeEnv("/workspace/.claude", {
      base,
      extra: { CLAUDE_CONFIG_DIR: "/elsewhere" },
    });
    expect(env.CLAUDE_CONFIG_DIR).toBe("/workspace/.claude");
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(env.DISABLE_AUTOUPDATER).toBe("1");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("sets CODEX_HOME", () => {
    const env = codexEnv("/workspace/.codex", { base });
    expect(env.CODEX_HOME).toBe("/workspace/.codex");
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.CODEX_API_KEY).toBeUndefined();
  });
});

describe("TextRingBuffer (fix 7)", () => {
  it("keeps only the tail", () => {
    const buf = new TextRingBuffer(10);
    buf.write("0123456789");
    buf.write("abcdef");
    expect(buf.length).toBe(10);
    expect(buf.text()).toBe("…6789abcdef");
  });
  it("stays bounded under many writes", () => {
    const buf = new TextRingBuffer(100);
    for (let i = 0; i < 10_000; i++) buf.write("line of stderr\n");
    expect(buf.length).toBe(100);
  });
});

describe("CrashLoopGuard (fix 3)", () => {
  it("blocks after maxCrashes inside the window, then cools down", () => {
    let now = 0;
    const guard = new CrashLoopGuard({
      maxCrashes: 3,
      windowMs: 1_000,
      cooldownMs: 5_000,
      now: () => now,
    });
    guard.recordCrash();
    guard.recordCrash();
    expect(guard.blockedForMs()).toBe(0);
    guard.recordCrash();
    expect(guard.blockedForMs()).toBe(5_000);
    now = 5_000;
    expect(guard.blockedForMs()).toBe(0);
  });
  it("forgets crashes outside the window and after a success", () => {
    let now = 0;
    const guard = new CrashLoopGuard({ maxCrashes: 2, windowMs: 100, now: () => now });
    guard.recordCrash();
    now = 500;
    guard.recordCrash();
    expect(guard.blockedForMs()).toBe(0);
    guard.recordSuccess();
    guard.recordCrash();
    expect(guard.blockedForMs()).toBe(0);
  });
});

describe("policy", () => {
  it("recognises denied tools in any spelling", () => {
    expect(isDeniedTool("Bash")).toBe(true);
    expect(isDeniedTool("Bash(git status:*)")).toBe(true);
    expect(isDeniedTool("webfetch")).toBe(true);
    expect(isDeniedTool("WebSearch")).toBe(true);
    expect(isDeniedTool("Read")).toBe(false);
  });
});

describe("process helpers", () => {
  it("terminate sends SIGTERM to the group, then SIGKILL if ignored", async () => {
    const runtime = new FakeRuntime();
    const child = runtime.spawn("claude", [], {});
    const fake = runtime.last().child;
    fake.ignoreSignals.add("SIGTERM");
    await terminate(child, runtime, { eofGraceMs: 5, termGraceMs: 5, killGraceMs: 50 });
    expect(runtime.kills).toEqual([
      { pid: -fake.pid, signal: "SIGTERM" },
      { pid: -fake.pid, signal: "SIGKILL" },
    ]);
    expect(fake.signalCode).toBe("SIGKILL");
    expect(fake.stdinEnded).toBe(true);
  });

  it("terminate stops at SIGTERM when the process obeys", async () => {
    const runtime = new FakeRuntime();
    const child = runtime.spawn("codex", [], {});
    await terminate(child, runtime, { eofGraceMs: 5, termGraceMs: 50 });
    expect(runtime.kills.map((k) => k.signal)).toEqual(["SIGTERM"]);
  });

  it("execCli resolves non-zero exits as data", async () => {
    const runtime = new FakeRuntime(({ child }) => {
      child.writeLine('{"loggedIn":false}');
      child.exit(1);
    });
    await expect(
      execCli(runtime, "claude", ["auth", "status"], { env: {} }),
    ).resolves.toMatchObject({
      code: 1,
      stdout: '{"loggedIn":false}\n',
    });
  });

  it("execCli rejects when the binary cannot start", async () => {
    const runtime = new FakeRuntime(({ child }) => child.failToStart());
    await expect(execCli(runtime, "missing", [], { env: {} })).rejects.toThrow("failed to start");
  });

  it("parses versions and reports health against the pin", async () => {
    expect(parseVersion("2.1.296 (Claude Code)")).toBe("2.1.296");
    expect(parseVersion("codex-cli 0.162.1")).toBe("0.162.1");
    const runtime = new FakeRuntime(({ child }) => {
      child.writeLine("2.1.200 (Claude Code)");
      child.exit(0);
    });
    await expect(checkCliHealth(runtime, "claude", {}, "2.1.296")).resolves.toEqual({
      ok: true,
      cliVersion: "2.1.200",
      pinnedVersion: "2.1.296",
      versionMatches: false,
    });
    const broken = new FakeRuntime(({ child }) => child.failToStart());
    await expect(checkCliHealth(broken, "claude", {}, "2.1.296")).resolves.toMatchObject({
      ok: false,
    });
  });
});
