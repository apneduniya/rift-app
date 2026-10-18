import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";

/**
 * Machine-wide memory for dynamic box sizing (ADR-0016, 2026-10-18), sampled by the box agent and
 * read by the box manager through `GET /metrics` before it stops the box. Machine-wide on purpose:
 * the CLIs and whisper-cli are child processes, so the agent's own RSS says little. A Boat resume
 * is a fresh boot, so "since the agent started" is "since the box started".
 *
 * Linux: used = MemTotal − MemAvailable from /proc/meminfo (page cache is not "used"), the PSI
 * `some avg10` from /proc/pressure/memory when the kernel has it, and `oom_kill` from /proc/vmstat
 * (since boot). Elsewhere (local development on macOS): os.totalmem/freemem,
 * no pressure, no OOM count. Numbers only, never content.
 */
export interface MemorySample {
  totalBytes: number;
  usedBytes: number;
  pressure: number | null;
  oomKills: number | null;
}

export type ReadText = (path: string) => string | null;

const readText: ReadText = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** One reading of the machine's memory. */
export function sampleMemory(read: ReadText = readText): MemorySample {
  const meminfo = read("/proc/meminfo");
  const kb = (key: string) => {
    const m = meminfo && new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(meminfo);
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = kb("MemTotal");
  const available = kb("MemAvailable");
  const psi = /^some avg10=([\d.]+)/m.exec(read("/proc/pressure/memory") ?? "");
  const oom = /^oom_kill (\d+)$/m.exec(read("/proc/vmstat") ?? "");
  const totalBytes = total ?? totalmem();
  return {
    totalBytes,
    usedBytes: Math.max(
      0,
      totalBytes - (total !== null && available !== null ? available : freemem()),
    ),
    pressure: psi ? Number(psi[1]) : null,
    oomKills: oom ? Number(oom[1]) : null,
  };
}

/** Peak memory since the agent started, sampled every `intervalMs` (default 5 s), and OOM kills. */
export class MemoryWatch {
  private readonly startedAt: number;
  private last: MemorySample;
  private peakUsed: number;
  private peakPressure: number | null;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly sample: () => MemorySample = () => sampleMemory(),
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
    this.last = sample();
    this.peakUsed = this.last.usedBytes;
    this.peakPressure = this.last.pressure;
  }

  start(intervalMs = 5_000): this {
    this.timer ??= setInterval(() => this.tick(), intervalMs).unref();
    return this;
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  tick(): void {
    this.last = this.sample();
    this.peakUsed = Math.max(this.peakUsed, this.last.usedBytes);
    if (this.last.pressure !== null)
      this.peakPressure = Math.max(this.peakPressure ?? 0, this.last.pressure);
  }

  /** A fresh reading folded into the peaks, for `/metrics`. */
  read(): {
    uptimeSeconds: number;
    memory: {
      totalBytes: number;
      usedBytes: number;
      peakUsedBytes: number;
      peakPressure: number | null;
    };
    oomKills: number;
  } {
    this.tick();
    // Since boot, not since the agent started: an agent the kernel killed and systemd restarted
    // still reports that kill (a Boat resume is a fresh boot, so it counts from the box's start).
    const oom = this.last.oomKills ?? 0;
    return {
      uptimeSeconds: Math.round((this.now() - this.startedAt) / 1000),
      memory: {
        totalBytes: this.last.totalBytes,
        usedBytes: this.last.usedBytes,
        peakUsedBytes: this.peakUsed,
        peakPressure: this.peakPressure,
      },
      oomKills: oom,
    };
  }
}
