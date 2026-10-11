/*
 * Derived from rocky-proxy `codex/src/jsonrpc.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: supervision. rocky-proxy's `onExit` rejected pending requests but told nobody
 * else, so a dead app-server left the session stream open forever, and `close()` was a bare
 * `proc.kill()`. Here an exit is reported to an exit handler (expected vs crash), stderr is a
 * bounded ring buffer, spawning is injectable, and close escalates SIGTERM → SIGKILL on the group.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import type { ChildProcess } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import { TransportError } from "../core/errors.js";
import {
  type ProcessRuntime,
  spawnCli,
  terminate,
  type TerminateOptions,
} from "../core/process.js";
import { TextRingBuffer } from "../core/ring-buffer.js";
import type { JsonRpcMessage } from "./protocol.js";

export type NotificationHandler = (method: string, params: unknown) => void;
export type ServerRequestHandler = (method: string, params: unknown) => Promise<unknown>;

export interface RpcExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  spawnError?: Error | undefined;
  /** True when we closed it; false means it died on its own (a crash). */
  expected: boolean;
  stderr: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const METHOD_NOT_FOUND = -32601;

/** Newline-delimited JSON-RPC 2.0 over a `codex app-server` child's stdio. */
export class CodexRpcClient {
  private readonly proc: ChildProcess;
  private readonly rl: Interface | undefined;
  private readonly pending = new Map<number | string, Pending>();
  private readonly stderr = new TextRingBuffer();
  private nextId = 1;
  private closing = false;
  private exitInfo: RpcExit | undefined;
  private readonly exitWaiters: Array<(info: RpcExit) => void> = [];

  private notificationHandler: NotificationHandler = () => undefined;
  private serverRequestHandler: ServerRequestHandler = async () => {
    throw new TransportError("No server-request handler registered");
  };

  constructor(
    private readonly runtime: ProcessRuntime,
    command: string,
    args: readonly string[],
    options: {
      cwd?: string | undefined;
      env: NodeJS.ProcessEnv;
      terminate?: TerminateOptions | undefined;
    },
  ) {
    this.terminateOptions = options.terminate;
    this.proc = spawnCli(runtime, command, args, { cwd: options.cwd, env: options.env });
    this.proc.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      setImmediate(() => this.settleExit({ code, signal }));
    });
    this.proc.on("error", (error: Error) =>
      this.settleExit({ code: null, signal: null, spawnError: error }),
    );
    this.proc.stderr?.on("data", (chunk: Buffer | string) => this.stderr.write(String(chunk)));
    if (this.proc.stdout) {
      this.rl = createInterface({ input: this.proc.stdout });
      this.rl.on("line", (line) => this.onLine(line));
    }
  }

  private readonly terminateOptions: TerminateOptions | undefined;

  onNotification(handler: NotificationHandler): void {
    this.notificationHandler = handler;
  }

  onServerRequest(handler: ServerRequestHandler): void {
    this.serverRequestHandler = handler;
  }

  get exited(): boolean {
    return this.exitInfo !== undefined;
  }

  waitForExit(): Promise<RpcExit> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((resolve) => this.exitWaiters.push(resolve));
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.exitInfo || this.closing)
      return Promise.reject(new TransportError("codex app-server is not running"));
    const id = this.nextId++;
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.write({ jsonrpc: "2.0", id, method, params });
    return promise as Promise<T>;
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  /** Stop the app-server and wait until it is gone. */
  async close(): Promise<void> {
    if (!this.closing) {
      this.closing = true;
      this.failAll(new TransportError("client closed"));
      if (!this.exitInfo) await terminate(this.proc, this.runtime, this.terminateOptions);
    }
    await this.waitForExit();
  }

  /** Kill immediately (interrupt fallback). Exit is reported as unexpected only if not closing. */
  async kill(): Promise<void> {
    await terminate(this.proc, this.runtime, { ...this.terminateOptions, eofGraceMs: 0 });
  }

  private write(message: unknown): void {
    if (this.exitInfo || this.closing) return;
    const stdin = this.proc.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded) return;
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return; // Non-JSON log line.
    }
    if (typeof message !== "object" || message === null) return;
    void this.dispatch(message as JsonRpcMessage);
  }

  private async dispatch(message: JsonRpcMessage): Promise<void> {
    const hasId = message.id !== undefined && message.id !== null;
    const method = typeof message.method === "string" ? message.method : undefined;

    if (hasId && method === undefined) {
      const id = message.id as number | string;
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (message.error) pending.reject(new TransportError(message.error.message));
      else pending.resolve(message.result);
      return;
    }
    if (hasId && method !== undefined) {
      try {
        const result = await this.serverRequestHandler(method, message.params);
        this.write({ jsonrpc: "2.0", id: message.id, result });
      } catch (error) {
        this.write({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: METHOD_NOT_FOUND,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
      return;
    }
    if (method !== undefined) this.notificationHandler(method, message.params);
  }

  private settleExit(info: Omit<RpcExit, "expected" | "stderr">): void {
    if (this.exitInfo) return;
    const exit: RpcExit = { ...info, expected: this.closing, stderr: this.stderr.text() };
    this.exitInfo = exit;
    this.failAll(new TransportError(`codex app-server exited (code ${info.code ?? "null"})`));
    this.rl?.close();
    for (const waiter of this.exitWaiters.splice(0)) waiter(exit);
  }

  private failAll(error: unknown): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
