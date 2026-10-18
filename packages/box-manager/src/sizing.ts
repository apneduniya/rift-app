/**
 * Dynamic box sizing (ADR-0016 "Dynamic box sizing", Adarsh 2026-10-18). A household box gets a
 * size class each time it is started or resumed, chosen from what it is about to do and how the
 * last run went. Most households only chat, so most boxes run `small`; voice notes and long jobs
 * get `standard`; `large` is for explicit heavy jobs or a box that keeps running out of memory.
 *
 * Classes are provider-neutral on purpose: the manager and its callers never name a vendor's
 * machine types (vendor isolation, ADR-0016 §6a). Each provider maps a class to its own sizes
 * (Boat: small → `small`, standard → `default`, large → `large`). A provider must give a class at
 * least the memory in `CLASS_MEMORY_BYTES`, so usage figures compare across providers.
 */
export const BOX_CLASSES = ["small", "standard", "large"] as const;
export type BoxClass = (typeof BOX_CLASSES)[number];

const GB = 1024 ** 3;
/** The memory a class guarantees (Boat: small 4 GB, default 8 GB, large 16 GB). */
export const CLASS_MEMORY_BYTES: Readonly<Record<BoxClass, number>> = {
  small: 4 * GB,
  standard: 8 * GB,
  large: 16 * GB,
};

/**
 * Last run's peak memory above this share of `small` means the household's normal load does not
 * fit `small` comfortably: start it at `standard` next time. The peak is machine-wide, so it
 * includes Boat's own services (1.0–1.25 GB measured on Boat, spike 2026-10-18) and the idle box
 * agent (~80 MB): a quiet `small` box already sits near 1.3 GB, leaving ~2.7 GB. Whisper `small`
 * peaks at 819 MB on Boat. 60% of 4 GB (≈ 2.4 GB) is that baseline plus one note or one modest
 * CLI turn, with room for one more before the kernel has to kill something. CLI memory during a
 * signed-in turn is not measured yet (signed-out CLIs: 38–157 MB); revisit when it is.
 */
export const SMALL_PEAK_SHARE = 0.6;
/** Runs in a row with an OOM kill at `standard` before a box starts `large`. */
export const OOM_RUNS_FOR_LARGE = 2;
/** A routine due within this window counts as pending work at start. */
export const ROUTINE_HORIZON_MS = 15 * 60_000;
/** At most one resize (stop, then start at another class) per box in this window. */
export const RESIZE_MIN_INTERVAL_MS = 10 * 60_000;

/**
 * Why a caller is starting the box. `transcription` and `long_job` count as pending work; a
 * caller with a known heavy job also sets `needs`. No content, no ids: it goes into cost logs.
 */
export type BoxWork = "chat" | "routine" | "sign_in" | "transcription" | "long_job";

/**
 * The hint a caller passes when it starts a box (optional, additive). `needs` asks for at least
 * that class; the manager may resize an idle running box up to it (never during a turn).
 */
export interface BoxNeed {
  needs?: BoxClass | undefined;
  work?: BoxWork | undefined;
}

/** What the last run of a box looked like, from the box agent's `/metrics` (no PII). */
export interface BoxUsage {
  /** The class the box ran at when this was observed. */
  class: BoxClass;
  /** Peak machine memory in use (total − available) since the box started. */
  peakMemoryBytes: number;
  /** Processes the kernel killed for memory since the box started. */
  oomKills: number;
  /** Consecutive runs at `standard` or above with an OOM kill. */
  oomStreak: number;
  at: Date;
}

/** Household facts known to the system when the box starts (counts only). */
export interface SizingSignals {
  /** Household members with their own plan sign-in in this box. */
  signedInMembers: number;
  /** Turns of household members dispatched or running. */
  activeTurns: number;
  /** Active routines of household members due within `ROUTINE_HORIZON_MS`. */
  routinesDue: number;
  /** Voice notes of household members still waiting for transcription. */
  pendingTranscriptions: number;
}

export interface SizingLimits {
  min: BoxClass;
  max: BoxClass;
}

/** Short reason codes for logs and `box_starts` (cost reporting). */
export type SizingReason =
  | "chat"
  | "needs"
  | "transcription"
  | "long_job"
  | "busy_household"
  | "peak_memory"
  | "oom"
  | "repeated_oom"
  | "min_class"
  | "max_class"
  /** The provider kept another size than asked (e.g. Boat refuses to shrink onto a smaller disk). */
  | "provider_kept";

export interface SizingDecision {
  class: BoxClass;
  reason: SizingReason;
}

/**
 * Members signed in at which several turns at once become likely enough to start `standard`
 * when there is also work in flight (each Claude Code process is a few hundred MB).
 */
export const BUSY_MEMBERS = 3;

export const DEFAULT_LIMITS: SizingLimits = { min: "small", max: "large" };

export function classRank(c: BoxClass): number {
  return BOX_CLASSES.indexOf(c);
}

export function largerClass(a: BoxClass, b: BoxClass): BoxClass {
  return classRank(a) >= classRank(b) ? a : b;
}

/**
 * The class to start a box at. Pure: everything it needs is in its arguments.
 * - `large`: an explicit `needs: large`, or repeated OOM kills at `standard`.
 * - `standard`: an explicit `needs: standard`; a voice note or long job pending (this start's
 *   own work or queued in the household); last run's peak above `SMALL_PEAK_SHARE` of `small`;
 *   an OOM kill on `small`; or a busy household (several sign-ins with turns or routines due).
 * - `small` otherwise: plain chat.
 * Then clamped to `limits` (BOX_MIN_CLASS / BOX_MAX_CLASS).
 */
export function chooseBoxClass(
  input: { need?: BoxNeed | undefined; signals: SizingSignals; usage: BoxUsage | null },
  limits: SizingLimits = DEFAULT_LIMITS,
): SizingDecision {
  return clamp(choose(input), limits);
}

function choose({
  need,
  signals,
  usage,
}: {
  need?: BoxNeed | undefined;
  signals: SizingSignals;
  usage: BoxUsage | null;
}): SizingDecision {
  if (need?.needs === "large") return { class: "large", reason: "needs" };
  if (usage && usage.oomStreak >= OOM_RUNS_FOR_LARGE)
    return { class: "large", reason: "repeated_oom" };
  if (need?.needs === "standard") return { class: "standard", reason: "needs" };
  if (need?.work === "long_job") return { class: "standard", reason: "long_job" };
  if (need?.work === "transcription" || signals.pendingTranscriptions > 0)
    return { class: "standard", reason: "transcription" };
  if (usage && usage.oomKills > 0) return { class: "standard", reason: "oom" };
  if (usage && usage.peakMemoryBytes > SMALL_PEAK_SHARE * CLASS_MEMORY_BYTES.small)
    return { class: "standard", reason: "peak_memory" };
  if (signals.signedInMembers >= BUSY_MEMBERS && signals.activeTurns + signals.routinesDue > 1)
    return { class: "standard", reason: "busy_household" };
  return { class: "small", reason: "chat" };
}

function clamp(d: SizingDecision, limits: SizingLimits): SizingDecision {
  if (classRank(d.class) < classRank(limits.min)) return { class: limits.min, reason: "min_class" };
  if (classRank(d.class) > classRank(limits.max)) return { class: limits.max, reason: "max_class" };
  return d;
}

/**
 * The usage record after a run: carries the OOM streak forward. A run at `standard` or above
 * with an OOM kill extends it; any run without one resets it; a run on `small` leaves it be (an
 * OOM there is expected and already moves the next start to `standard`).
 */
export function nextUsage(
  previous: BoxUsage | null,
  run: { class: BoxClass; peakMemoryBytes: number; oomKills: number; at: Date },
): BoxUsage {
  const prior = previous?.oomStreak ?? 0;
  const oomStreak = run.oomKills === 0 ? 0 : run.class === "small" ? prior : prior + 1;
  return { ...run, oomStreak };
}

export function isBoxClass(v: unknown): v is BoxClass {
  return typeof v === "string" && (BOX_CLASSES as readonly string[]).includes(v);
}
