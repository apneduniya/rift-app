export interface BackoffOptions {
  initialMs: number;
  maxMs: number;
  factor: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 1_000, maxMs: 60_000, factor: 2 };

/** Exponential backoff with up to 20% jitter; `attempt` starts at 0. */
export function backoffDelay(attempt: number, opts: BackoffOptions, random = Math.random): number {
  const base = Math.min(opts.maxMs, opts.initialMs * opts.factor ** attempt);
  return Math.round(base * (0.8 + 0.2 * random()));
}
