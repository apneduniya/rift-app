import { type BoxEndpoint, boxHeaders, boxUrl } from "./endpoint.js";

/**
 * The box agent's `GET /metrics` (ADR-0016 dynamic sizing): machine-wide memory since the box
 * started (a resume is a fresh boot, so counters start over) and what is in flight right now.
 * Counts and bytes only, never content or ids.
 */
export interface BoxMetrics {
  uptimeSeconds: number;
  memory: {
    totalBytes: number;
    /** In use now: total − available (page cache excluded). */
    usedBytes: number;
    /** Highest `usedBytes` sampled since the agent started. */
    peakUsedBytes: number;
    /** Highest Linux PSI `some avg10` seen (percent), null where the kernel has no PSI. */
    peakPressure: number | null;
  };
  /** Processes the kernel killed for memory since the agent started (0 where unknown). */
  oomKills: number;
  busy: {
    /** `/turn` streams open now. */
    turns: number;
    /** Voice notes queued or being transcribed. */
    transcriptions: number;
    /** Sign-in flows started and not yet finished (an OAuth code still to come). */
    signIns: number;
  };
}

/** Anything in flight that a stop would cut off (a stop drops memory on Boat). */
export function boxBusy(m: BoxMetrics): boolean {
  return m.busy.turns > 0 || m.busy.transcriptions > 0 || m.busy.signIns > 0;
}

/** `GET /metrics`; null when the agent can't be reached or is too old to have it. */
export async function boxMetrics(
  endpoint: BoxEndpoint,
  timeoutMs = 3_000,
  f: typeof fetch = fetch,
): Promise<BoxMetrics | null> {
  try {
    const res = await f(boxUrl(endpoint, "/metrics"), {
      headers: boxHeaders(endpoint),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return parseMetrics(await res.json());
  } catch {
    return null;
  }
}

export function parseMetrics(v: unknown): BoxMetrics | null {
  const o = obj(v);
  const memory = obj(o?.["memory"]);
  const busy = obj(o?.["busy"]);
  if (!o || !memory || !busy) return null;
  const total = n(memory["totalBytes"]);
  const used = n(memory["usedBytes"]);
  const peak = n(memory["peakUsedBytes"]);
  const turns = n(busy["turns"]);
  const transcriptions = n(busy["transcriptions"]);
  const signIns = n(busy["signIns"]);
  if (total === null || used === null || peak === null) return null;
  if (turns === null || transcriptions === null || signIns === null) return null;
  return {
    uptimeSeconds: n(o["uptimeSeconds"]) ?? 0,
    memory: {
      totalBytes: total,
      usedBytes: used,
      peakUsedBytes: peak,
      peakPressure: n(memory["peakPressure"]),
    },
    oomKills: n(o["oomKills"]) ?? 0,
    busy: { turns, transcriptions, signIns },
  };
}

function n(x: unknown): number | null {
  return typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}
