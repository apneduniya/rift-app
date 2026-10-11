/**
 * Test doubles for CLI processes. No test in this package starts a real `claude` or `codex`.
 *
 * `FakeChild` looks enough like a `ChildProcess` for the drivers: piped stdio, pid, exit fields and
 * `exit` / `close` / `error` events. `FakeRuntime` records spawns and routes group signals to the
 * matching fake, so SIGTERM → SIGKILL escalation can be asserted without touching real processes.
 */
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import type { ProcessRuntime } from "../core/process.js";

let nextPid = 40_000;

export class FakeChild extends EventEmitter {
  readonly pid: number;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** Signals this fake pretends not to notice (to test escalation). */
  ignoreSignals = new Set<NodeJS.Signals>();
  readonly signals: NodeJS.Signals[] = [];
  readonly stdinLines: string[] = [];
  stdinEnded = false;
  private buffered = "";

  constructor() {
    super();
    this.pid = nextPid++;
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.buffered += String(chunk);
      let newline = this.buffered.indexOf("\n");
      while (newline >= 0) {
        const line = this.buffered.slice(0, newline);
        this.buffered = this.buffered.slice(newline + 1);
        this.stdinLines.push(line);
        this.emit("stdin-line", line);
        newline = this.buffered.indexOf("\n");
      }
    });
    this.stdin.on("finish", () => {
      this.stdinEnded = true;
      this.emit("stdin-end");
    });
  }

  /** Parsed JSON objects written to stdin so far. */
  stdinJson(): Array<Record<string, unknown>> {
    return this.stdinLines.map((l) => JSON.parse(l) as Record<string, unknown>);
  }

  writeLine(value: unknown): void {
    this.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
  }

  writeStderr(text: string): void {
    this.stderr.write(text);
  }

  /** Replay an NDJSON fixture onto stdout, with `{{key}}` placeholders substituted. */
  replay(lines: string[], vars: Record<string, string> = {}): void {
    for (const line of lines) {
      this.writeLine(line.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? ""));
    }
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.receiveSignal(signal);
    return true;
  }

  receiveSignal(signal: NodeJS.Signals): void {
    this.signals.push(signal);
    if (this.ignoreSignals.has(signal) || this.exited) return;
    this.exit(null, signal);
  }

  get exited(): boolean {
    return this.exitCode !== null || this.signalCode !== null;
  }

  /** Exit after pending stdout has been delivered. */
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exited) return;
    if (code === null && signal === null) code = 0;
    this.exitCode = code;
    this.signalCode = signal;
    setImmediate(() => {
      this.stdout.end();
      this.stderr.end();
      this.emit("exit", code, signal);
      this.emit("close", code, signal);
    });
  }

  /** Simulate a spawn failure (ENOENT): `error` then `close`, never `exit`. */
  failToStart(message = "spawn ENOENT"): void {
    setImmediate(() => {
      this.emit("error", Object.assign(new Error(message), { code: "ENOENT" }));
      this.emit("close", null, null);
    });
  }

  asChildProcess(): ChildProcess {
    return this as unknown as ChildProcess;
  }
}

export interface SpawnCall {
  command: string;
  args: string[];
  options: SpawnOptions;
  child: FakeChild;
}

export class FakeRuntime implements ProcessRuntime {
  readonly calls: SpawnCall[] = [];
  readonly kills: Array<{ pid: number; signal: NodeJS.Signals }> = [];

  /** Called for every spawn to script the fake; defaults to an inert child. */
  constructor(private readonly onSpawn: (call: SpawnCall) => void = () => undefined) {}

  readonly spawn = (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess => {
    const child = new FakeChild();
    const call: SpawnCall = { command, args: [...args], options, child };
    this.calls.push(call);
    this.onSpawn(call);
    return child.asChildProcess();
  };

  readonly kill = (pid: number, signal: NodeJS.Signals): void => {
    this.kills.push({ pid, signal });
    const target = this.calls.find((c) => c.child.pid === Math.abs(pid))?.child;
    if (!target) {
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    }
    target.receiveSignal(signal);
  };

  last(): SpawnCall {
    const call = this.calls.at(-1);
    if (!call) throw new Error("nothing was spawned");
    return call;
  }
}

/** Read an NDJSON fixture next to the calling test. Blank lines and `//` comments are skipped. */
export function readFixture(url: URL): string[] {
  return readFileSync(url, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("//"));
}

/** Collect a driver stream to an array. */
export async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

/** Wait until `predicate` holds, polling on the macrotask queue. */
export async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
