/**
 * Crash-loop guard (pattern from codex-acp `CrashLoopGuard.ts`, re-implemented).
 *
 * Counts unexpected CLI exits in a sliding window. Once `maxCrashes` happen within `windowMs`, the
 * driver refuses to spawn for `cooldownMs` and fails turns fast with `crash_loop`, instead of
 * burning the user's plan and the box's CPU on a binary that dies on start.
 */
export interface CrashLoopGuardOptions {
  maxCrashes?: number | undefined;
  windowMs?: number | undefined;
  cooldownMs?: number | undefined;
  now?: (() => number) | undefined;
}

export class CrashLoopGuard {
  private crashes: number[] = [];
  private blockedUntil = 0;
  private readonly maxCrashes: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(options: CrashLoopGuardOptions = {}) {
    this.maxCrashes = options.maxCrashes ?? 3;
    this.windowMs = options.windowMs ?? 60_000;
    this.cooldownMs = options.cooldownMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Record an unexpected exit. */
  recordCrash(): void {
    const t = this.now();
    this.crashes = this.crashes.filter((c) => t - c < this.windowMs);
    this.crashes.push(t);
    if (this.crashes.length >= this.maxCrashes) {
      this.blockedUntil = t + this.cooldownMs;
      this.crashes = [];
    }
  }

  /** A clean turn resets the count. */
  recordSuccess(): void {
    this.crashes = [];
  }

  /** Milliseconds until spawning is allowed again; 0 when allowed. */
  blockedForMs(): number {
    return Math.max(0, this.blockedUntil - this.now());
  }
}
