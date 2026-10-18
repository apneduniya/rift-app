import type { BoxEndpoint } from "./endpoint.js";
import type { BoxClass, BoxNeed, BoxUsage, SizingReason, SizingSignals } from "./sizing.js";
import type { HouseholdActivity } from "./warm.js";

/** Where boxes are recorded (Postgres in the services; memory in tests). */
export type BoxRecordStatus = "new" | "running" | "stopped" | "error" | "destroyed";

/** Secrets of one box, kept encrypted at rest by the store. */
export interface BoxSecrets {
  agentToken: string;
  query?: Readonly<Record<string, string>> | undefined;
  /** Route headers (Boat's `Cookie: _port_auth=…`). */
  headers?: Readonly<Record<string, string>> | undefined;
}

export interface BoxRecord {
  id: string;
  driver: string;
  externalId: string | null;
  status: BoxRecordStatus;
  endpoint: string | null;
  workspaceRoot: string | null;
  secrets: BoxSecrets;
  lastUsedAt: Date;
  /** The size class of the last start; null before the first start with dynamic sizing. */
  size: BoxClass | null;
  /** The last run's memory and OOM kills, from the box agent (no PII). */
  usage: BoxUsage | null;
  /** The last stop-to-resize, for the rate limit. */
  resizedAt: Date | null;
  /** Its family closed: waiting to be deleted through the provider (never started again). */
  destroyRequestedAt: Date | null;
}

export type BoxRecordPatch = Partial<
  Pick<BoxRecord, "status" | "externalId" | "endpoint" | "workspaceRoot" | "secrets">
>;

export interface BoxStore {
  /** The user's household box, created with `newSecrets()` if the household has none. */
  ensureMine(userId: string, driver: string, newSecrets: () => BoxSecrets): Promise<BoxRecord>;
  /**
   * Whose sign-in a turn of `userId` runs on (their own plan, else a household-shared one) and
   * that household's box. Null when the user has no usable plan of `provider`.
   */
  forTurn(
    userId: string,
    provider: "claude" | "codex",
  ): Promise<{ account: string; box: BoxRecord | null } | null>;
  get(id: string): Promise<BoxRecord | null>;
  save(id: string, patch: BoxRecordPatch): Promise<void>;
  touch(id: string): Promise<void>;
  /** Running boxes unused since `before`. */
  idle(before: Date): Promise<BoxRecord[]>;
  /** Stopped boxes holding a sign-in, unused since `before`. */
  stale(before: Date): Promise<BoxRecord[]>;
  /** Does any household member have a plan sign-in in this box? */
  signedIn(id: string): Promise<boolean>;
  /** Household counts for the sizing policy; routines count when due before `horizon`. */
  signals(id: string, horizon: Date): Promise<SizingSignals>;
  /** Records a start's class (on the box) and adds it to the start log for cost reporting. */
  recordStart(id: string, start: BoxStartRecord): Promise<void>;
  saveUsage(id: string, usage: BoxUsage): Promise<void>;
  /**
   * Claims the box's one resize per window, across processes: true (and `resized_at` set to now)
   * only if the last resize was before `before`.
   */
  claimResize(id: string, before: Date): Promise<boolean>;
  /**
   * Sign-ins waiting to be removed from this box: people who left its family (ADR-0021 as
   * built). Anyone back in the family since is never listed.
   */
  removalsDue(id: string): Promise<string[]>;
  /** The box agent removed (`ok`) or failed to remove an account's sign-in. */
  accountRemoved(id: string, account: string, ok: boolean): Promise<void>;
  /** Running boxes with sign-ins waiting to be removed. */
  withRemovals(): Promise<BoxRecord[]>;
  /** Boxes of closed families waiting to be deleted, past their retry backoff. */
  toDestroy(): Promise<BoxRecord[]>;
  /** The provider deleted it: mark it destroyed, clear its endpoint, audit. */
  destroyed(id: string): Promise<void>;
  /** The provider's delete failed (`error`: a short code). Returns attempts so far. */
  destroyFailed(id: string, error: string): Promise<number>;
  /** Closes the box's open run in the start log (the stop time, for awake-hour metering). */
  recordStop(id: string): Promise<void>;
  /**
   * The household's turns since `since` by local hour, and those since `recentSince`, for the
   * warm window. Null when the box has no household (counts only, no content).
   */
  activity(id: string, since: Date, recentSince: Date): Promise<HouseholdActivity | null>;
  /**
   * Fleet-wide awake hours by class since `since` (runs left open by a crash or the substrate's
   * own stop count at most `maxOpenMs`), and starts since `startsSince`.
   */
  fleetUsage(since: Date, startsSince: Date, maxOpenMs: number): Promise<FleetUsage>;
}

export interface FleetUsage {
  hoursByClass: Readonly<Partial<Record<BoxClass, number>>>;
  starts: number;
}

/** One box start, for cost reporting: no PII, no content. */
export interface BoxStartRecord {
  driver: string;
  class: BoxClass;
  reason: SizingReason;
  /** True when the box was stopped and started again to change size. */
  resize: boolean;
}

/** A box ready for a turn: where it is and whose sign-in to use (ADR-0005 plan scope). */
export interface TurnBox {
  endpoint: BoxEndpoint;
  account: string;
}

export interface SweepResult {
  stopped: number;
  woken: number;
  failed: number;
  /** Boxes of closed families deleted through the provider. */
  destroyed: number;
}

/** What the portal and the worker use; the box manager and the shared dev box implement it. */
export interface Boxes {
  /** The user's household box, created on demand and running (plan sign-in, ADR-0016 §3). */
  forSignIn(userId: string, need?: BoxNeed): Promise<BoxEndpoint>;
  /**
   * The box and sign-in for a turn of `userId`, running; null if they have no usable plan.
   * `need` says what the caller is about to do (dynamic sizing); omit it for plain chat.
   */
  forTurn(userId: string, provider: "claude" | "codex", need?: BoxNeed): Promise<TurnBox | null>;
  /** Mark the box used (end of a turn, sign-in poll). */
  release(endpoint: BoxEndpoint): Promise<void>;
  /**
   * Stop idle boxes; wake signed-in boxes before the substrate drops a stopped disk; remove the
   * sign-ins of people who left a family from running boxes; delete the boxes of closed families.
   */
  sweep(): Promise<SweepResult>;
  /**
   * Someone left the family of box `boxId` (ADR-0021 as built): remove the waiting sign-ins now
   * if the box is running; a stopped box has them removed when it next starts. Never starts a
   * box. Returns how many were removed.
   */
  removeSignIns(boxId: string): Promise<number>;
}
