/**
 * Adaptive warm window (ADR-0016 §8 "Warm window", 2026-10-18). After its last use a household box
 * stays awake for a window that depends on the household and on the fleet's spend, instead of a
 * fixed 10 minutes:
 * - longer in the hours this household actually uses Otie, and while a conversation is going on;
 * - short in its other daytime hours, and shortest at night;
 * - shorter for everyone once the month's box spend runs ahead of the fleet budget, and longer
 *   when the substrate's daily start limit is close (a cold start is then worse than awake time).
 *
 * Pure and table-tested; the manager feeds it. Nothing here names a vendor: prices and limits
 * come from the provider (`BoxProvider.pricing`) and the budget from configuration. The defaults
 * are what docs/engineering/cost-model.md shows fits the monthly budget at 50 users.
 */

export interface WarmPolicy {
  /** Window in this household's active hours, or while a conversation is going on. */
  activeMs: number;
  /** Window in the household's other daytime hours. */
  quietMs: number;
  /**
   * Window at night. Not 0: a stop takes Boat 5–30 s to archive, and a reply a minute later would
   * wait for the archive and a resume and cost a start.
   */
  nightMs: number;
  /** Night in the household's local time: from this hour (inclusive) to `nightTo` (exclusive). */
  nightFrom: number;
  nightTo: number;
  /** An hour of the day is "active" with at least this many turns in it over the lookback. */
  activeHourTurns: number;
  /** A conversation is going on when this many turns started within `burstMs`. */
  burstTurns: number;
  burstMs: number;
  /** Turn history the hours are learnt from. */
  lookbackDays: number;
  /** Below this many turns in the lookback, the household is new: daytime counts as active. */
  minHistoryTurns: number;
  /**
   * Never keep a box awake longer than this without use. Keep it under the provider's own
   * safety auto-stop (Boat: 30 minutes, pushed back on every use).
   */
  maxMs: number;
  /** Start-limit pressure: lengthen windows when starts in 24 h pass this share of the limit. */
  startPressureShare: number;
  /** Spend pace: a month's budget may run this far (as a share of it) ahead of the calendar. */
  paceSlackShare: number;
}

export const DEFAULT_WARM_POLICY: WarmPolicy = {
  activeMs: 10 * 60_000,
  quietMs: 2 * 60_000,
  nightMs: 60_000,
  nightFrom: 22,
  nightTo: 7,
  activeHourTurns: 3,
  burstTurns: 2,
  burstMs: 20 * 60_000,
  lookbackDays: 14,
  minHistoryTurns: 10,
  maxMs: 25 * 60_000,
  startPressureShare: 0.8,
  paceSlackShare: 0.1,
};

/** One household's turns, for the window: counts only. */
export interface HouseholdActivity {
  /** IANA zone the hours are counted in (the household admin's). */
  timeZone: string;
  /** Turns per local hour of day (24 entries) over the lookback. */
  turnsByHour: readonly number[];
  /** Turns started within `burstMs`. */
  recentTurns: number;
}

/** Fleet-wide figures for the cost cap and the start limit. */
export interface FleetState {
  /** Box compute spent this calendar month (UTC), in USD; null when the provider has no prices. */
  spentUsd: number | null;
  /** The month's box budget in USD; null for no cap. */
  budgetUsd: number | null;
  /** How far through the month we are, 0–1. */
  monthElapsed: number;
  /** Box starts in the last 24 hours, and the substrate's daily limit (null: none known). */
  startsLastDay: number;
  startsPerDay: number | null;
}

export type WarmReason =
  | "conversation"
  | "active_hours"
  | "new_household"
  | "quiet"
  | "night"
  | "start_pressure"
  | "over_pace"
  | "over_budget";

export interface WarmDecision {
  ms: number;
  reason: WarmReason;
}

/** The local hour of `at` in `timeZone` (0–23); UTC if the zone is unknown. */
export function localHour(at: Date, timeZone: string): number {
  try {
    const h = new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone })
      .formatToParts(at)
      .find((p) => p.type === "hour")?.value;
    return Number(h) % 24;
  } catch {
    return at.getUTCHours();
  }
}

function isNight(hour: number, p: WarmPolicy): boolean {
  return p.nightFrom <= p.nightTo
    ? hour >= p.nightFrom && hour < p.nightTo
    : hour >= p.nightFrom || hour < p.nightTo;
}

/** The household's own window, before the fleet's budget and limits. */
function householdWindow(
  now: Date,
  activity: HouseholdActivity | null,
  p: WarmPolicy,
): WarmDecision {
  if (activity && activity.recentTurns >= p.burstTurns)
    return { ms: p.activeMs, reason: "conversation" };
  const hour = localHour(now, activity?.timeZone ?? "UTC");
  const night = isNight(hour, p);
  const total = activity ? activity.turnsByHour.reduce((s, n) => s + n, 0) : 0;
  if (!activity || total < p.minHistoryTurns)
    return night ? { ms: p.nightMs, reason: "night" } : { ms: p.activeMs, reason: "new_household" };
  // This hour or the next: a family that chats at 19:00 is likely to at 19:55 too.
  const here = activity.turnsByHour[hour] ?? 0;
  const next = activity.turnsByHour[(hour + 1) % 24] ?? 0;
  if (Math.max(here, next) >= p.activeHourTurns) return { ms: p.activeMs, reason: "active_hours" };
  return night ? { ms: p.nightMs, reason: "night" } : { ms: p.quietMs, reason: "quiet" };
}

/**
 * How long a box may stay awake after its last use. The fleet rules, in order: over the month's
 * budget, every box gets the night window; near the daily start limit, at least the active window
 * (a refused start leaves a message unanswered, which is worse than a few cents); spending ahead
 * of the calendar, at most the quiet window.
 */
export function warmWindow(
  now: Date,
  activity: HouseholdActivity | null,
  fleet: FleetState | null,
  p: WarmPolicy = DEFAULT_WARM_POLICY,
): WarmDecision {
  const own = householdWindow(now, activity, p);
  const clamp = (d: WarmDecision): WarmDecision => ({ ...d, ms: Math.min(d.ms, p.maxMs) });
  if (!fleet) return clamp(own);
  const { spentUsd, budgetUsd } = fleet;
  if (spentUsd !== null && budgetUsd !== null && spentUsd >= budgetUsd)
    return clamp({ ms: Math.min(own.ms, p.nightMs), reason: "over_budget" });
  if (
    fleet.startsPerDay !== null &&
    fleet.startsLastDay >= p.startPressureShare * fleet.startsPerDay
  )
    return clamp(own.ms >= p.activeMs ? own : { ms: p.activeMs, reason: "start_pressure" });
  if (spentUsd !== null && budgetUsd !== null) {
    const allowance = budgetUsd * (fleet.monthElapsed + p.paceSlackShare);
    if (spentUsd > allowance && own.ms > p.quietMs)
      return clamp({ ms: p.quietMs, reason: "over_pace" });
  }
  return clamp(own);
}

/** The shortest window the policy can give: the sweep looks at boxes idle at least this long. */
export function shortestWindow(p: WarmPolicy): number {
  return Math.min(p.activeMs, p.quietMs, p.nightMs, p.maxMs);
}

/** Start of the calendar month (UTC) and how far through it `now` is. */
export function monthProgress(now: Date): { start: Date; elapsed: number } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, elapsed: (now.getTime() - start.getTime()) / (end.getTime() - start.getTime()) };
}
