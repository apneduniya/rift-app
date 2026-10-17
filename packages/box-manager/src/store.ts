import type { BoxEndpoint } from "./endpoint.js";

/** Where boxes are recorded (Postgres in the services; memory in tests). */
export type BoxRecordStatus = "new" | "running" | "stopped" | "error" | "destroyed";

/** Secrets of one box, kept encrypted at rest by the store. */
export interface BoxSecrets {
  agentToken: string;
  query?: Readonly<Record<string, string>> | undefined;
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
}

/** What the portal and the worker use; the box manager and the shared dev box implement it. */
export interface Boxes {
  /** The user's household box, created on demand and running (plan sign-in, ADR-0016 §3). */
  forSignIn(userId: string): Promise<BoxEndpoint>;
  /** The box and sign-in for a turn of `userId`, running; null if they have no usable plan. */
  forTurn(userId: string, provider: "claude" | "codex"): Promise<TurnBox | null>;
  /** Mark the box used (end of a turn, sign-in poll). */
  release(endpoint: BoxEndpoint): Promise<void>;
  /** Stop idle boxes; wake signed-in boxes before the substrate drops a stopped disk. */
  sweep(): Promise<SweepResult>;
}
