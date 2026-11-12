/*
 * Replaces rocky-proxy's `CodexProvider` / `CodexSession` (Apache-2.0) for Rift's run model.
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: one `codex app-server` per turn resuming the stored thread; supervision (an
 * app-server exit ends the stream with a fatal error; group SIGTERM → SIGKILL; crash-loop guard);
 * turn identity with a cancel queued until the Codex turn id is known; `turn/interrupt` first and a
 * kill only as fallback; `auth_required` mapping; locked per-turn config; device-code sign-in.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { CrashLoopGuard, type CrashLoopGuardOptions } from "../core/crash-guard.js";
import { codexEnv } from "../core/env.js";
import { AuthFlowError } from "../core/errors.js";
import type { DriverEvent } from "../core/events.js";
import { checkCliHealth } from "../core/health.js";
import { denyAll, type PermissionHandler } from "../core/permissions.js";
import { type ProcessRuntime, resolveRuntime } from "../core/process.js";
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
import { handleCodexServerRequest } from "./approvals.js";
import { accountToStatus, CodexDeviceLogin } from "./auth.js";
import { CodexRpcClient, type RpcExit } from "./jsonrpc.js";
import { decodeCodexNotification, mapRateLimits } from "./normalize.js";
import {
  buildThreadParams,
  codexConfigArgs,
  codexConfigOverrides,
  codexOneShotOverrides,
  TURN_TOKEN_ENV,
} from "./options.js";
import type {
  GetAccountRateLimitsResponse,
  GetAccountResponse,
  ThreadStartParams,
  ThreadStartResponse,
  TurnStartResponse,
} from "./protocol.js";

const CLIENT_INFO = { name: "rift-agent-driver", title: null, version: "0.0.0" } as const;
const CAPABILITIES = {
  experimentalApi: false,
  requestAttestation: false,
  mcpServerOpenaiFormElicitation: false,
};

/** `thread/resume` fails this way for a thread that never ran a turn; start fresh instead. */
export function isNoRolloutError(error: unknown): boolean {
  return /no rollout found/i.test(error instanceof Error ? error.message : String(error));
}

export interface CodexDriverOptions {
  /** `CODEX_HOME`: where Codex keeps the user's sign-in, e.g. `/workspace/.codex`. */
  codexHome: string;
  binary?: string | undefined;
  baseEnv?: NodeJS.ProcessEnv | undefined;
  extraEnv?: Record<string, string> | undefined;
  onPermission?: PermissionHandler | undefined;
  /**
   * Where the per-turn config overrides go. `both` (default) sends the per-thread `config` map and
   * the `-c` spawn flags; the spike decides which one to keep.
   */
  configTransport?: "thread" | "spawn" | "both" | undefined;
  interruptGraceMs?: number | undefined;
  crashLoop?: CrashLoopGuardOptions | undefined;
  /** How long a device-code sign-in stays open. */
  loginTimeoutMs?: number | undefined;
  runtime?: Partial<ProcessRuntime> | undefined;
}

export class CodexDriver implements AgentDriver {
  readonly provider = "codex" as const;
  private readonly runtime: ProcessRuntime;
  private readonly command: string;
  private readonly guard: CrashLoopGuard;
  private readonly scheduler: TurnScheduler;
  private login: CodexDeviceLogin | undefined;
  /** One-shot calls in flight: `close()` ends each with `failed` and stops its app-server. */
  private readonly oneShots = new Set<() => Promise<void>>();
  /** Finished one-shots whose process is still being stopped: `close()` waits for them. */
  private readonly teardowns = new Set<Promise<void>>();

  constructor(private readonly options: CodexDriverOptions) {
    this.runtime = resolveRuntime(options.runtime);
    this.command = options.binary ?? "codex";
    this.guard = new CrashLoopGuard(options.crashLoop);
    this.scheduler = new TurnScheduler((req, channel) => this.startTurn(req, channel));
  }

  private env(set?: Record<string, string>): NodeJS.ProcessEnv {
    return codexEnv(this.options.codexHome, {
      base: this.options.baseEnv,
      extra: this.options.extraEnv,
      set,
    });
  }

  /** Spawn and initialize an app-server. */
  private async connect(
    args: readonly string[] = [],
    cwd?: string,
    set?: Record<string, string>,
  ): Promise<CodexRpcClient> {
    const client = new CodexRpcClient(this.runtime, this.command, ["app-server", ...args], {
      cwd,
      env: this.env(set),
    });
    try {
      await client.request("initialize", { clientInfo: CLIENT_INFO, capabilities: CAPABILITIES });
      client.notify("initialized");
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  private async withClient<T>(fn: (client: CodexRpcClient) => Promise<T>): Promise<T> {
    const client = await this.connect();
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  }

  health(): Promise<HealthStatus> {
    return checkCliHealth(this.runtime, this.command, this.env(), PINNED_CLI_VERSIONS.codex);
  }

  async authStart(): Promise<AuthStartResult> {
    await this.login?.cancel();
    this.login = undefined;
    const client = await this.connect();
    try {
      const { login, url, userCode } = await CodexDeviceLogin.start(
        client,
        this.options.loginTimeoutMs ?? 15 * 60_000,
      );
      this.login = login;
      void login.completed.then(() => {
        if (this.login === login) this.login = undefined;
      });
      return { url, userCode };
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  async authCode(): Promise<void> {
    throw new AuthFlowError(
      "Codex signs in with a device code on OpenAI's page; there is no code to paste.",
      "not_supported",
    );
  }

  authStatus(): Promise<AuthStatusResult> {
    return this.withClient(async (client) =>
      accountToStatus(await client.request<GetAccountResponse>("account/read", {})),
    );
  }

  /** `account/read {refreshToken: true}`: Codex's own refresh-token flow, then the status. */
  async refreshSignIn(): Promise<void> {
    await this.withClient((client) =>
      client.request<GetAccountResponse>("account/read", { refreshToken: true }),
    );
  }

  async rateLimits(): Promise<RateLimits | undefined> {
    try {
      return await this.withClient(async (client) => {
        const res = await client.request<GetAccountRateLimitsResponse>(
          "account/rateLimits/read",
          undefined,
        );
        return mapRateLimits(res.rateLimits);
      });
    } catch {
      return undefined;
    }
  }

  turn(request: TurnRequest): AsyncIterable<DriverEvent> {
    return this.scheduler.turn(request);
  }

  cancel(turnId: string): Promise<void> {
    return this.scheduler.cancel(turnId);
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

  /**
   * One tool-less call in its own app-server (ADR-0036 amendment): an ephemeral thread with the
   * caller's instructions in place of Codex's, no MCP servers, not queued behind the running turn.
   * The prompt and the answer are never logged.
   */
  async oneShot(request: OneShotRequest): Promise<OneShotResult> {
    const transport = this.options.configTransport ?? "both";
    const overrides = codexOneShotOverrides();
    let client: CodexRpcClient;
    try {
      const spawnArgs = transport === "thread" ? [] : codexConfigArgs(overrides);
      client = new CodexRpcClient(this.runtime, this.command, ["app-server", ...spawnArgs], {
        cwd: request.cwd,
        env: this.env(),
      });
    } catch {
      request.onExited?.();
      return { ok: false, code: "spawn_failed" };
    }
    const { promise, resolve } = Promise.withResolvers<OneShotResult>();
    const timer = setTimeout(() => resolve({ ok: false, code: "timeout" }), request.timeoutMs);
    let authFailed = false;
    let limited = false;
    let text = "";
    let codexTurnId: string | undefined;
    client.onServerRequest((method, params) => handleCodexServerRequest(method, params, denyAll));
    client.onNotification((method, params) => {
      const decoded = decodeCodexNotification(method, params);
      if (decoded.authFailed) authFailed = true;
      if (codexTurnId && decoded.codexTurnId && decoded.codexTurnId !== codexTurnId) return;
      for (const e of decoded.events) {
        if (e.type === "text_delta") text += e.text;
        if (e.type === "rate_limits" && e.limits.status === "rejected") limited = true;
      }
      if (!decoded.result) return;
      if (authFailed) resolve({ ok: false, code: "auth_required" });
      else if (decoded.result.subtype !== "success")
        resolve({ ok: false, code: limited ? "usage_limit" : "failed" });
      else resolve({ ok: true, text });
    });
    void client.waitForExit().then((exit) => {
      if (exit.spawnError) resolve({ ok: false, code: "spawn_failed" });
      else resolve({ ok: false, code: authFailed ? "auth_required" : "failed" });
    });
    void (async () => {
      await client.request("initialize", { clientInfo: CLIENT_INFO, capabilities: CAPABILITIES });
      client.notify("initialized");
      const account = await client.request<GetAccountResponse>("account/read", {});
      if (!accountToStatus(account).signedIn) return resolve({ ok: false, code: "auth_required" });
      const start = await client.request<ThreadStartResponse>("thread/start", {
        cwd: request.cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        model: request.model,
        baseInstructions: request.system,
        ephemeral: true,
        ...(transport === "spawn" ? {} : { config: overrides }),
      } satisfies ThreadStartParams);
      const turn = await client.request<TurnStartResponse>("turn/start", {
        threadId: start.thread.id,
        input: [{ type: "text", text: request.prompt, text_elements: [] }],
        model: request.model,
      });
      codexTurnId = turn.turn.id;
    })().catch(() => resolve({ ok: false, code: "failed" }));
    const stop = async (): Promise<void> => {
      resolve({ ok: false, code: "failed" });
      await client.kill();
      await client.close();
    };
    this.oneShots.add(stop);
    const result = await promise;
    clearTimeout(timer);
    this.oneShots.delete(stop);
    // Stop the app-server without holding the caller (it may be past its wall clock), and say when
    // it is gone (`close` waits for the exit).
    const tearing = client
      .close()
      .catch(() => undefined)
      .finally(() => {
        this.teardowns.delete(tearing);
        request.onExited?.();
      });
    this.teardowns.add(tearing);
    return result;
  }

  private startTurn(request: TurnRequest, channel: TurnChannel): TurnExecution {
    const blockedMs = this.guard.blockedForMs();
    if (blockedMs > 0) {
      channel.finish(
        errorEvent(
          "crash_loop",
          `Codex keeps crashing; retry in ${Math.ceil(blockedMs / 1000)}s.`,
          true,
        ),
      );
      return { stop: () => undefined, done: Promise.resolve() };
    }

    const transport = this.options.configTransport ?? "both";
    const overrides = codexConfigOverrides(request);
    const spawnArgs = transport === "thread" ? [] : codexConfigArgs(overrides);
    const client = new CodexRpcClient(this.runtime, this.command, ["app-server", ...spawnArgs], {
      cwd: request.cwd,
      env: this.env({ [TURN_TOKEN_ENV]: request.mcp.turnToken }),
    });

    let threadId: string | undefined;
    let codexTurnId: string | undefined;
    let authFailed = false;
    let stopRequested = false;
    let interruptSent = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const { promise: ended, resolve: resolveEnded } = Promise.withResolvers<void>();

    const finishAuthRequired = (): void => {
      channel.emit({ type: "auth_required", provider: "codex" });
      channel.finish(errorEvent("auth_required", "Codex sign-in is missing or expired.", false));
      resolveEnded();
    };

    const sendInterrupt = (): void => {
      if (interruptSent || !threadId || !codexTurnId) return;
      interruptSent = true;
      client.request("turn/interrupt", { threadId, turnId: codexTurnId }).catch(() => undefined);
    };

    let learnedTurn: ((id: string) => void) | undefined;
    const learnTurnId = (id: string | undefined): void => {
      if (!id || codexTurnId) return;
      codexTurnId = id;
      // A cancel that arrived before Codex told us its turn id is sent now.
      if (stopRequested) sendInterrupt();
      learnedTurn?.(id);
    };

    client.onServerRequest((method, params) =>
      handleCodexServerRequest(method, params, this.options.onPermission ?? denyAll),
    );
    const finishTurn = (
      result: NonNullable<ReturnType<typeof decodeCodexNotification>["result"]>,
    ) => {
      this.guard.recordSuccess();
      if (authFailed) finishAuthRequired();
      else {
        channel.finishWithResult(result);
        resolveEnded();
      }
    };
    // A `turn/completed` that came before we knew our turn's id, by its id.
    const early = new Map<
      string,
      NonNullable<ReturnType<typeof decodeCodexNotification>["result"]>
    >();
    learnedTurn = (id) => {
      const result = early.get(id);
      if (result && !channel.finished) finishTurn(result);
    };
    client.onNotification((method, params) => {
      const decoded = decodeCodexNotification(method, params);
      // Only `turn/started` (and the `turn/start` reply) say which turn is ours. Other
      // notifications carry a turn id too, and after `thread/resume` Codex sends the previous
      // turn's token usage (`thread/tokenUsage/updated`, Codex 0.162.1, live run 2): learning
      // from it made the driver ignore its own turn's completion until the wall clock ran out.
      if (method === "turn/started") learnTurnId(decoded.codexTurnId);
      if (decoded.authFailed) authFailed = true;
      for (const event of decoded.events) channel.emit(event);
      if (!decoded.result) return;
      if (decoded.codexTurnId && !codexTurnId) {
        early.set(decoded.codexTurnId, decoded.result);
        return;
      }
      if (decoded.codexTurnId && codexTurnId && decoded.codexTurnId !== codexTurnId) return;
      finishTurn(decoded.result);
    });

    const onExit = (exit: RpcExit): void => {
      if (!channel.finished) {
        if (exit.spawnError) {
          this.guard.recordCrash();
          channel.finish(
            errorEvent("spawn_failed", `Codex failed to start: ${exit.spawnError.message}`, true),
          );
        } else if (channel.stopReason) {
          channel.finishStopped();
        } else if (exit.expected) {
          channel.finish(errorEvent("protocol_error", "The turn ended without a result.", false));
        } else {
          this.guard.recordCrash();
          const tail = exit.stderr.trim().slice(-300);
          channel.finish(
            errorEvent(
              "process_exited",
              `codex app-server exited (code ${exit.code ?? "null"}${exit.signal ? `, ${exit.signal}` : ""})${tail ? `: ${tail}` : ""}`,
              true,
            ),
          );
        }
      }
      resolveEnded();
    };
    void client.waitForExit().then(onExit);

    const run = async (): Promise<void> => {
      await client.request("initialize", { clientInfo: CLIENT_INFO, capabilities: CAPABILITIES });
      client.notify("initialized");

      const account = await client.request<GetAccountResponse>("account/read", {});
      if (!accountToStatus(account).signedIn) {
        finishAuthRequired();
        return;
      }

      const params = buildThreadParams(request, transport === "spawn" ? undefined : overrides);
      let start: ThreadStartResponse;
      if (request.resumeId) {
        try {
          start = await client.request<ThreadStartResponse>("thread/resume", {
            ...params,
            threadId: request.resumeId,
          });
        } catch (error) {
          if (!isNoRolloutError(error)) throw error;
          start = await client.request<ThreadStartResponse>("thread/start", params);
        }
      } else {
        start = await client.request<ThreadStartResponse>("thread/start", params);
      }
      threadId = start.thread.id;
      channel.emit({
        type: "session_init",
        sessionId: start.thread.id,
        model: start.model,
        cwd: start.cwd,
      });
      if (channel.stopReason) {
        channel.finishStopped();
        resolveEnded();
        return;
      }

      const turn = await client.request<TurnStartResponse>("turn/start", {
        threadId,
        input: [
          { type: "text", text: request.prompt, text_elements: [] },
          ...(request.images ?? []).map((path) => ({ type: "localImage" as const, path })),
        ],
        ...(request.model ? { model: request.model } : {}),
      });
      learnTurnId(turn.turn.id);
    };

    const done = (async () => {
      try {
        await run();
        await ended;
      } catch (error) {
        if (!channel.finished && !client.exited) {
          if (channel.stopReason) channel.finishStopped();
          else
            channel.finish(
              errorEvent(
                "protocol_error",
                `Codex rejected the turn: ${error instanceof Error ? error.message : String(error)}`,
                false,
              ),
            );
        }
      } finally {
        if (killTimer) clearTimeout(killTimer);
        await client.close();
        // close() resolves after the exit is recorded; make sure the channel saw it.
        onExit(await client.waitForExit());
      }
    })();

    const stop = (): void => {
      if (stopRequested) return;
      stopRequested = true;
      sendInterrupt();
      killTimer = setTimeout(() => void client.kill(), this.options.interruptGraceMs ?? 5_000);
    };

    return { stop, done };
  }
}
