/**
 * Outbound pacing per Rift number (ADR-0002 §3 ban hygiene): a token bucket with random jitter,
 * so bursts (morning briefs at 7:00) are spread out like a person typing, not a bot blasting.
 */
export interface PacerOptions {
  /** Sustained messages per minute per number. */
  perMinute: number;
  /** Short burst allowance. */
  burst: number;
  /** Extra random delay per message, in ms, as [min, max]. */
  jitterMs: readonly [number, number];
  now?: () => number;
  random?: () => number;
}

export class OutboundPacer {
  private tokens: number;
  private last: number;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(private readonly opts: PacerOptions) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.tokens = opts.burst;
    this.last = this.now();
  }

  /** Milliseconds to wait before this send; reserves the slot. */
  reserve(): number {
    const t = this.now();
    const ratePerMs = this.opts.perMinute / 60_000;
    this.tokens = Math.min(this.opts.burst, this.tokens + (t - this.last) * ratePerMs);
    this.last = t;
    this.tokens -= 1;
    const wait = this.tokens >= 0 ? 0 : -this.tokens / ratePerMs;
    const [lo, hi] = this.opts.jitterMs;
    return Math.ceil(wait + lo + this.random() * (hi - lo));
  }
}

/**
 * Proactive messages (briefs, nudges, reminders) per user per local day, after which the
 * notification gate holds the rest for the next brief.
 */
export function withinProactiveCap(sentToday: number, cap: number): boolean {
  return sentToday < cap;
}
