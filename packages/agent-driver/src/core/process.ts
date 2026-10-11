/*
 * Derived from rocky-proxy `core/src/process-spawn.ts` and the teardown in
 * `claude-cli/src/transport.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: dropped cross-spawn (boxes are Linux); spawn and kill are injectable so tests
 * never start real binaries; process-group SIGTERM→SIGKILL shared by both drivers; bounded output.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { type ChildProcess, spawn, type SpawnOptions } from "node:child_process";
import { TransportError } from "./errors.js";
import { TextRingBuffer } from "./ring-buffer.js";

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;
export type KillFn = (pid: number, signal: NodeJS.Signals) => void;

/** How the drivers start and signal processes. Tests replace both. */
export interface ProcessRuntime {
  spawn: SpawnFn;
  /** Signal a pid; a negative pid addresses the process group. */
  kill: KillFn;
}

export const defaultRuntime: ProcessRuntime = {
  spawn: (command, args, options) => spawn(command, [...args], options),
  kill: (pid, signal) => {
    process.kill(pid, signal);
  },
};

export function resolveRuntime(partial?: Partial<ProcessRuntime>): ProcessRuntime {
  return {
    spawn: partial?.spawn ?? defaultRuntime.spawn,
    kill: partial?.kill ?? defaultRuntime.kill,
  };
}

/**
 * Spawn a CLI in its own process group (so its MCP / tool descendants die with it), with piped
 * stdio. `detached` on POSIX creates the group; boxes are Linux.
 */
export function spawnCli(
  runtime: ProcessRuntime,
  command: string,
  args: readonly string[],
  options: { cwd?: string | undefined; env: NodeJS.ProcessEnv },
): ChildProcess {
  return runtime.spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
}

export function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Resolve `true` if `p` settles within `ms`, else `false`. Never rejects. */
export async function settledWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      p.then(
        () => true,
        () => true,
      ),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Signal the child's process group, falling back to the child itself. Never throws. */
export function signalGroup(
  child: ChildProcess,
  runtime: ProcessRuntime,
  signal: NodeJS.Signals,
): void {
  const pid = child.pid;
  if (pid !== undefined) {
    try {
      runtime.kill(-pid, signal);
      return;
    } catch {
      // ESRCH (already gone) or EPERM: fall through to the direct signal.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already gone.
  }
}

export interface TerminateOptions {
  /** How long the process gets to exit on its own after stdin closes (EOF), before SIGTERM. */
  eofGraceMs?: number | undefined;
  /** How long SIGTERM gets before SIGKILL. */
  termGraceMs?: number | undefined;
  /** How long to wait for the exit after SIGKILL. */
  killGraceMs?: number | undefined;
}

/**
 * Stop a CLI and make sure it is gone: end stdin and give it a moment, SIGTERM the group, SIGKILL the group if it has
 * not exited within the grace window. Awaited, so callers can rely on the process being gone.
 */
export async function terminate(
  child: ChildProcess,
  runtime: ProcessRuntime,
  options: TerminateOptions = {},
): Promise<void> {
  try {
    child.stdin?.end();
  } catch {
    // stdin already closed.
  }
  if (hasExited(child)) return;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  const eofGraceMs = options.eofGraceMs ?? 500;
  if (eofGraceMs > 0 && (await settledWithin(exited, eofGraceMs))) return;
  signalGroup(child, runtime, "SIGTERM");
  if (await settledWithin(exited, options.termGraceMs ?? 2_000)) return;
  signalGroup(child, runtime, "SIGKILL");
  await settledWithin(exited, options.killGraceMs ?? 1_000);
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run a short CLI command to completion. Resolves with the exit code (a non-zero exit is data, e.g.
 * `claude auth status` exits 1 when signed out); rejects only when the process cannot start or
 * times out. Output is bounded.
 */
export function execCli(
  runtime: ProcessRuntime,
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; cwd?: string | undefined; timeoutMs?: number | undefined },
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = runtime.spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (cause) {
      reject(new TransportError(`${command} failed to start`, { cause }));
      return;
    }
    const stdout = new TextRingBuffer(256 * 1024);
    const stderr = new TextRingBuffer(16 * 1024);
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signalGroup(child, runtime, "SIGKILL");
      reject(new TransportError(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer | string) => stdout.write(String(chunk)));
    child.stderr?.on("data", (chunk: Buffer | string) => stderr.write(String(chunk)));
    child.on("error", (cause) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new TransportError(`${command} failed to start`, { cause }));
    });
    child.on("close", (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: stdout.text(), stderr: stderr.text() });
    });
  });
}

/** `1.2.3` from `claude --version` / `codex --version` output. */
export function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}
