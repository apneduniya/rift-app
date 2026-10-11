/*
 * Derived from rocky-proxy `claude-cli/src/transport.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: injectable process runtime; env passed in already built from the allowlist
 * (no claude-profiles lookup); bounded stderr ring buffer; shared process-group teardown; the close
 * handler reports exit code, signal and stderr tail; control requests can time out.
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
import type {
  CanUseToolRequest,
  InboundControlRequest,
  InboundControlResponse,
  StreamMessage,
} from "./protocol.js";

export type StreamHandler = (message: StreamMessage) => void;
export type CanUseToolHandler = (
  request: CanUseToolRequest,
  signal: AbortSignal,
) => Promise<unknown>;

export interface TransportExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the process never started. */
  spawnError?: Error | undefined;
  stderr: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Drives one `claude` process over stdio. The same NDJSON pipe carries conversation messages (to
 * the stream handler) and the control protocol: requests we send (`initialize`, `interrupt`,
 * `get_usage`) and `can_use_tool` requests the CLI sends us.
 */
export class ClaudeCliTransport {
  private readonly proc: ChildProcess;
  private readonly rl: Interface | undefined;
  private readonly pending = new Map<string, Pending>();
  private readonly inflightInbound = new Map<string, AbortController>();
  private readonly stderr = new TextRingBuffer();
  private exited = false;
  private closing = false;
  private idCounter = 0;
  private exitInfo: TransportExit | undefined;
  private readonly exitWaiters: Array<(info: TransportExit) => void> = [];

  private streamHandler: StreamHandler = () => undefined;
  private canUseTool: CanUseToolHandler = async () => ({
    behavior: "deny",
    message: "No permission handler configured.",
  });

  constructor(
    args: readonly string[],
    private readonly options: {
      runtime: ProcessRuntime;
      command: string;
      cwd?: string | undefined;
      env: NodeJS.ProcessEnv;
      terminate?: TerminateOptions | undefined;
    },
  ) {
    this.proc = spawnCli(options.runtime, options.command, args, {
      cwd: options.cwd,
      env: options.env,
    });
    this.proc.on("exit", (code: number | null, signal: NodeJS.Signals | null) =>
      this.onExit(code, signal),
    );
    this.proc.on("error", (error: Error) => this.onSpawnError(error));
    this.proc.stderr?.on("data", (chunk: Buffer | string) => this.stderr.write(String(chunk)));
    if (this.proc.stdout) {
      this.rl = createInterface({ input: this.proc.stdout });
      this.rl.on("line", (line) => this.onLine(line));
    }
  }

  get pid(): number | undefined {
    return this.proc.pid;
  }

  onStream(handler: StreamHandler): void {
    this.streamHandler = handler;
  }

  onCanUseTool(handler: CanUseToolHandler): void {
    this.canUseTool = handler;
  }

  /** Resolves once the process has exited (or failed to start). */
  waitForExit(): Promise<TransportExit> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((resolve) => this.exitWaiters.push(resolve));
  }

  stderrTail(): string {
    return this.stderr.text();
  }

  /** Write one user turn to stdin. */
  sendUser(content: string): void {
    this.write({ type: "user", message: { role: "user", content }, parent_tool_use_id: null });
  }

  /** No more input: the CLI exits after the current turn. */
  endInput(): void {
    try {
      this.proc.stdin?.end();
    } catch {
      // Already closed.
    }
  }

  /** Send a control request and await the CLI's response. */
  control<T = unknown>(
    subtype: string,
    extra: Record<string, unknown> = {},
    timeoutMs = 10_000,
  ): Promise<T> {
    if (this.exited || this.closing) return Promise.reject(new TransportError("transport closed"));
    const requestId = `req_${++this.idCounter}_${Date.now().toString(36)}`;
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new TransportError(`control request ${subtype} timed out`));
      }, timeoutMs);
      this.pending.set(requestId, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
    this.write({ type: "control_request", request_id: requestId, request: { subtype, ...extra } });
    return promise as Promise<T>;
  }

  /** Stop the CLI: end stdin, SIGTERM the group, SIGKILL if needed. Awaited. */
  async close(): Promise<void> {
    if (this.closing) {
      await this.waitForExit();
      return;
    }
    this.closing = true;
    for (const controller of this.inflightInbound.values()) controller.abort();
    this.inflightInbound.clear();
    this.failAll(new TransportError("transport closed"));
    if (!this.exited) await terminate(this.proc, this.options.runtime, this.options.terminate);
  }

  /** Kill the process group without waiting for an interrupt (fallback path). */
  async kill(): Promise<void> {
    await terminate(this.proc, this.options.runtime, { termGraceMs: 0, ...this.options.terminate });
  }

  private write(message: unknown): void {
    if (this.exited || this.closing) return;
    const stdin = this.proc.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded) return;
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return; // Non-JSON log line.
    }
    if (!isRecord(message) || typeof message.type !== "string") return;
    this.dispatch(message);
  }

  private dispatch(message: Record<string, unknown>): void {
    switch (message.type) {
      case "control_response": {
        const { response } = message as unknown as InboundControlResponse;
        const pending = this.pending.get(response.request_id);
        if (!pending) return;
        this.pending.delete(response.request_id);
        if (response.subtype === "error") {
          pending.reject(new TransportError(response.error ?? "control request failed"));
        } else {
          pending.resolve(response.response);
        }
        return;
      }
      case "control_request":
        void this.handleInboundControl(message as unknown as InboundControlRequest);
        return;
      case "control_cancel_request": {
        const id = String(message.request_id);
        this.inflightInbound.get(id)?.abort();
        this.inflightInbound.delete(id);
        return;
      }
      case "keep_alive":
      case "transcript_mirror":
        return;
      default:
        this.streamHandler(message as StreamMessage);
    }
  }

  private async handleInboundControl(message: InboundControlRequest): Promise<void> {
    const { request_id: requestId, request } = message;
    if (request.subtype !== "can_use_tool") {
      this.write({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: requestId,
          error: `Unsupported control subtype '${request.subtype}'`,
        },
      });
      return;
    }
    const controller = new AbortController();
    this.inflightInbound.set(requestId, controller);
    try {
      const result = await this.canUseTool(request as CanUseToolRequest, controller.signal);
      this.write({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response: result },
      });
    } catch (error) {
      this.write({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: requestId,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      this.inflightInbound.delete(requestId);
    }
  }

  private settleExit(info: TransportExit): void {
    if (this.exitInfo) return;
    this.exited = true;
    this.exitInfo = info;
    this.failAll(new TransportError(`claude CLI exited (code ${info.code ?? "null"})`));
    this.rl?.close();
    for (const waiter of this.exitWaiters.splice(0)) waiter(info);
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    // Let readline flush the last stdout lines before reporting the exit.
    setImmediate(() => this.settleExit({ code, signal, stderr: this.stderr.text() }));
  }

  /** Node emits `error` (then `close`, never `exit`) when the binary cannot start. */
  private onSpawnError(error: Error): void {
    this.settleExit({ code: null, signal: null, spawnError: error, stderr: this.stderr.text() });
  }

  private failAll(error: unknown): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
