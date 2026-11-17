/*
 * Replaces rocky-proxy's `ClaudeCliProvider` / `ClaudeCliSession` (Apache-2.0) for Rift's run model.
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: one `claude` process per turn resuming the stored session, turn identity and a
 * single terminal event via TurnScheduler, cancel through the `interrupt` control request with a
 * process-group kill only as fallback, `auth_required` mapping, crash-loop guard, headless sign-in.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { CrashLoopGuard, type CrashLoopGuardOptions } from "../core/crash-guard.js";
import { claudeEnv } from "../core/env.js";
import { AuthFlowError } from "../core/errors.js";
import type { DriverEvent } from "../core/events.js";
import { checkCliHealth } from "../core/health.js";
import { denyAll, type PermissionHandler } from "../core/permissions.js";
import { execCli, type ProcessRuntime, resolveRuntime, settledWithin } from "../core/process.js";
import { errorEvent, type TurnChannel, type TurnExecution, TurnScheduler } from "../core/turns.js";
import type {
  AgentDriver,
  AuthStartResult,
  AuthStatusResult,
  HealthStatus,
  OneShotRequest,
  OneShotResult,
  TurnRequest,
} from "../core/types.js";
import type { RateLimits } from "../core/usage.js";
import { PINNED_CLI_VERSIONS } from "../core/versions.js";
import { ClaudeArgFiles } from "./arg-files.js";
import { CLAUDE_STATUS_ARGS, ClaudeLogin, parseClaudeAuthStatus } from "./auth.js";
import { ClaudeStreamDecoder, isClaudeAuthFailureText } from "./normalize.js";
import { buildClaudeOneShotArgs, buildClaudeTurnArgs } from "./options.js";
import { buildCanUseTool } from "./permissions.js";
import { ClaudeCliTransport } from "./transport.js";
import { readClaudeRateLimits } from "./usage.js";

export interface ClaudeCliDriverOptions {
  /** `CLAUDE_CONFIG_DIR`: where the CLI keeps the user's sign-in, e.g. `/workspace/.claude`. */
  configDir: string;
  /** Binary path; defaults to `claude` on PATH. */
  binary?: string | undefined;
  /** The box agent's environment (filtered through the allowlist). Defaults to `process.env`. */
  baseEnv?: NodeJS.ProcessEnv | undefined;
  /** Extra variables for the CLI. Provider keys are stripped regardless. */
  extraEnv?: Record<string, string> | undefined;
  /** Answers permission prompts for tools outside `allowedTools`. Default: deny. */
  onPermission?: PermissionHandler | undefined;
  /** `--setting-sources` (see options.ts). */
  settingSources?: string | undefined;
  /**
   * More absolute directories the file tools must not touch (other members' and group folders).
   * The config dir and the per-turn arg-file dir are always denied.
   */
  extraDenyPaths?: readonly string[] | undefined;
  /** Where per-turn arg files go. Defaults to the OS temp dir. */
  tempDir?: string | undefined;
  /**
   * Per-turn arg files readable by the agent's group (0750/0640) instead of 0600, for a box where
   * the CLI runs as another user and a root helper hands the files to it (ADR-0016).
   */
  groupReadableArgFiles?: boolean | undefined;
  /** How long an interrupt gets before the process group is killed. */
  interruptGraceMs?: number | undefined;
  /** How long the CLI gets to exit on its own after its result. */
  exitGraceMs?: number | undefined;
  crashLoop?: CrashLoopGuardOptions | undefined;
  login?: { urlTimeoutMs?: number; loginTimeoutMs?: number; codeTimeoutMs?: number } | undefined;
  /** Test seam: spawn / kill. */
  runtime?: Partial<ProcessRuntime> | undefined;
}

export class ClaudeCliDriver implements AgentDriver {
  readonly provider = "claude" as const;
  private readonly runtime: ProcessRuntime;
  private readonly command: string;
  private readonly guard: CrashLoopGuard;
  private readonly scheduler: TurnScheduler;
  private login: ClaudeLogin | undefined;
  /** One-shot calls in flight: `close()` ends each with `failed` and stops its process. */
  private readonly oneShots = new Set<() => Promise<void>>();
  /** Finished one-shots whose process is still being stopped: `close()` waits for them. */
  private readonly teardowns = new Set<Promise<void>>();

  constructor(private readonly options: ClaudeCliDriverOptions) {
    this.runtime = resolveRuntime(options.runtime);
    this.command = options.binary ?? "claude";
    this.guard = new CrashLoopGuard(options.crashLoop);
    this.scheduler = new TurnScheduler((req, channel) => this.startTurn(req, channel));
  }

  private env(): NodeJS.ProcessEnv {
    return claudeEnv(this.options.configDir, {
      base: this.options.baseEnv,
      extra: this.options.extraEnv,
    });
  }

  health(): Promise<HealthStatus> {
    return checkCliHealth(this.runtime, this.command, this.env(), PINNED_CLI_VERSIONS.claude);
  }

  async authStart(): Promise<AuthStartResult> {
    await this.login?.cancel();
    const login = new ClaudeLogin({
      runtime: this.runtime,
      command: this.command,
      env: this.env(),
      urlTimeoutMs: this.options.login?.urlTimeoutMs,
      loginTimeoutMs: this.options.login?.loginTimeoutMs,
      codeTimeoutMs: this.options.login?.codeTimeoutMs,
    });
    this.login = login;
    return { url: await login.url() };
  }

  async authCode(code: string): Promise<void> {
    const login = this.login;
    if (!login)
      throw new AuthFlowError("No Claude sign-in is in progress. Start again.", "no_login");
    try {
      await login.submitCode(code);
    } finally {
      if (this.login === login && !login.running) this.login = undefined;
    }
  }

  async authStatus(): Promise<AuthStatusResult> {
    const { stdout } = await execCli(this.runtime, this.command, CLAUDE_STATUS_ARGS, {
      env: this.env(),
    });
    return parseClaudeAuthStatus(stdout);
  }

  /**
   * The usage probe (`get_usage`, no model call) is an authenticated request to Anthropic, so the
   * CLI refreshes a sign-in that is about to run out before making it.
   */
  async refreshSignIn(): Promise<void> {
    await this.rateLimits();
  }

  rateLimits(): Promise<RateLimits | undefined> {
    return readClaudeRateLimits({ runtime: this.runtime, command: this.command, env: this.env() });
  }

  turn(request: TurnRequest): AsyncIterable<DriverEvent> {
    return this.scheduler.turn(request);
  }

  cancel(turnId: string): Promise<void> {
    return this.scheduler.cancel(turnId);
  }

  /**
   * One tool-less call in its own process (ADR-0036 amendment). Not queued behind the running
   * turn, not counted by the crash guard. The prompt and the answer are never logged.
   */
  async oneShot(request: OneShotRequest): Promise<OneShotResult> {
    const files = new ClaudeArgFiles(this.options.tempDir, this.options.groupReadableArgFiles);
    let transport: ClaudeCliTransport;
    try {
      const args = buildClaudeOneShotArgs(request, files, {
        denyPaths: [
          this.options.configDir,
          ...(this.options.extraDenyPaths ?? []),
          ...(request.denyPaths ?? []),
        ],
      });
      transport = new ClaudeCliTransport(args, {
        runtime: this.runtime,
        command: this.command,
        cwd: request.cwd,
        // No CLAUDE.md from anywhere (the agent may have written one); memory is already off.
        env: { ...this.env(), CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" },
      });
    } catch {
      files.cleanup();
      request.onExited?.();
      return { ok: false, code: "spawn_failed" };
    }
    const { promise, resolve } = Promise.withResolvers<OneShotResult>();
    const decoder = new ClaudeStreamDecoder();
    let authFailed = false;
    let limited = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      resolve({ ok: false, code: "timeout" });
    }, request.timeoutMs);
    transport.onCanUseTool(buildCanUseTool(denyAll));
    transport.onStream((message) => {
      const decoded = decoder.decode(message);
      if (decoded.authFailed) authFailed = true;
      for (const e of decoded.events)
        if (e.type === "rate_limits" && e.limits.status === "rejected") limited = true;
      if (!decoded.result) return;
      if (authFailed) resolve({ ok: false, code: "auth_required" });
      else if (decoded.result.isError)
        resolve({ ok: false, code: limited ? "usage_limit" : "failed" });
      else resolve({ ok: true, text: decoded.result.text ?? "" });
      transport.endInput();
    });
    void (async () => {
      await transport.control("initialize", { hooks: {} }).catch(() => undefined);
      transport.sendUser(request.prompt);
      const exit = await transport.waitForExit();
      if (exit.spawnError) resolve({ ok: false, code: "spawn_failed" });
      else if (authFailed || isClaudeAuthFailureText(exit.stderr))
        resolve({ ok: false, code: "auth_required" });
      else resolve({ ok: false, code: limited ? "usage_limit" : "failed" });
    })();
    const teardown = async (kill: boolean): Promise<void> => {
      if (kill) await transport.kill();
      await transport.close();
      files.cleanup();
    };
    const stop = async (): Promise<void> => {
      resolve({ ok: false, code: "failed" });
      await teardown(true);
    };
    this.oneShots.add(stop);
    const result = await promise;
    clearTimeout(timer);
    this.oneShots.delete(stop);
    // The answer is back (or too late): stop the process without holding the caller, and say when
    // it is gone (after the kill, its exit is awaited a little longer).
    const tearing = teardown(timedOut)
      .then(async () => void (await settledWithin(transport.waitForExit(), 2_000)))
      .catch(() => undefined)
      .finally(() => {
        this.teardowns.delete(tearing);
        request.onExited?.();
      });
    this.teardowns.add(tearing);
    return result;
  }

  async close(): Promise<void> {
    await this.login?.cancel();
    this.login = undefined;
    const oneShots = [...this.oneShots];
    this.oneShots.clear();
    await Promise.all([
      this.scheduler.close(),
      ...oneShots.map((stop) => stop()),
      ...this.teardowns,
    ]);
  }

  private startTurn(request: TurnRequest, channel: TurnChannel): TurnExecution {
    const blockedMs = this.guard.blockedForMs();
    if (blockedMs > 0) {
      channel.finish(
        errorEvent(
          "crash_loop",
          `Claude Code keeps crashing; retry in ${Math.ceil(blockedMs / 1000)}s.`,
          true,
        ),
      );
      return { stop: () => undefined, done: Promise.resolve() };
    }

    const files = new ClaudeArgFiles(this.options.tempDir, this.options.groupReadableArgFiles);
    let transport: ClaudeCliTransport;
    try {
      const args = buildClaudeTurnArgs(request, files, {
        settingSources: this.options.settingSources,
        denyPaths: [
          this.options.configDir,
          ...(this.options.extraDenyPaths ?? []),
          ...(request.denyPaths ?? []),
        ],
      });
      transport = new ClaudeCliTransport(args, {
        runtime: this.runtime,
        command: this.command,
        cwd: request.cwd,
        env: this.env(),
      });
    } catch (error) {
      files.cleanup();
      throw error;
    }

    const decoder = new ClaudeStreamDecoder();
    let authFailed = false;
    let stopping = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;

    const finishAuthRequired = (): void => {
      channel.emit({ type: "auth_required", provider: "claude" });
      channel.finish(errorEvent("auth_required", "Claude sign-in is missing or expired.", false));
    };

    transport.onCanUseTool(buildCanUseTool(this.options.onPermission ?? denyAll));
    transport.onStream((message) => {
      const decoded = decoder.decode(message);
      if (decoded.authFailed) authFailed = true;
      for (const event of decoded.events) channel.emit(event);
      if (!decoded.result) return;
      if (authFailed) finishAuthRequired();
      else channel.finishWithResult(decoded.result);
      this.guard.recordSuccess();
      // One process per turn: no more input, let the CLI exit; kill it if it lingers.
      transport.endInput();
      exitTimer = setTimeout(() => void transport.close(), this.options.exitGraceMs ?? 2_000);
    });

    const done = (async () => {
      try {
        await transport.control("initialize", { hooks: {} }).catch(() => undefined);
        transport.sendUser(request.prompt);
        const exit = await transport.waitForExit();
        if (channel.finished) return;
        if (exit.spawnError) {
          this.guard.recordCrash();
          channel.finish(
            errorEvent(
              "spawn_failed",
              `Claude Code failed to start: ${exit.spawnError.message}`,
              true,
            ),
          );
        } else if (authFailed || isClaudeAuthFailureText(exit.stderr)) {
          finishAuthRequired();
        } else if (channel.stopReason) {
          channel.finishStopped();
        } else {
          this.guard.recordCrash();
          const tail = exit.stderr.trim().slice(-300);
          channel.finish(
            errorEvent(
              "process_exited",
              `Claude Code exited (code ${exit.code ?? "null"}${exit.signal ? `, ${exit.signal}` : ""})${tail ? `: ${tail}` : ""}`,
              true,
            ),
          );
        }
      } finally {
        if (killTimer) clearTimeout(killTimer);
        if (exitTimer) clearTimeout(exitTimer);
        await transport.close();
        files.cleanup();
      }
    })();

    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      // Interrupt is the CLI's own cancel; SIGTERM would leave the turn unfinished (exit 143).
      transport.control("interrupt").catch(() => undefined);
      killTimer = setTimeout(() => void transport.kill(), this.options.interruptGraceMs ?? 5_000);
    };

    return { stop, done };
  }
}
