/**
 * The substrate contract (ADR-0016 §6a, §7): what a box provider (local processes, Boat, later
 * Fly.io or Rift's own Firecracker fleet) must do for one box. Nothing vendor-specific crosses this
 * line: the manager knows a box only by Rift's id and the provider's opaque `externalId`.
 */
export type BoxState = "running" | "starting" | "stopped" | "missing" | "error";

/** What a provider needs to bring a box up: Rift's id and the box agent's secret. */
export interface BoxSpec {
  boxId: string;
  agentToken: string;
  /** Set when re-creating a box the substrate lost: the old machine id (fresh idempotency). */
  replaces?: string | undefined;
}

export interface BoxHandle {
  boxId: string;
  /** The provider's own machine id. */
  externalId: string;
}

/** How to reach the box agent. `query` holds route secrets some providers need; never log it. */
export interface BoxAccess {
  url: string;
  workspaceRoot: string;
  query?: Readonly<Record<string, string>> | undefined;
}

export interface BoxProvider {
  /** Stored with the box, e.g. `local` or `boat`. */
  readonly driver: string;
  /** Provision a new box running the box agent with `spec.agentToken`. Safe to retry. */
  create(spec: BoxSpec): Promise<{ externalId: string }>;
  /** Wake a stopped box (cold start). Its workspace survives. */
  start(box: BoxHandle, spec: BoxSpec): Promise<void>;
  /** Stop it; the workspace (sign-ins, CLI sessions) stays. */
  stop(box: BoxHandle): Promise<void>;
  /** Delete it and its workspace for good. Only ever called by a person (runbook). */
  destroy(box: BoxHandle): Promise<void>;
  status(box: BoxHandle): Promise<BoxState>;
  endpoint(box: BoxHandle): Promise<BoxAccess>;
  /** Push back the provider's own auto-stop deadline, if it has one. */
  keepAlive?(box: BoxHandle): Promise<void>;
}

export type BoxUnavailableReason = "capacity" | "provider" | "unhealthy" | "error" | "no_box";

/** The box can't be used right now. Messages never carry secrets or endpoints. */
export class BoxUnavailable extends Error {
  constructor(
    readonly reason: BoxUnavailableReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "BoxUnavailable";
  }
}
