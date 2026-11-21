/**
 * The substrate contract (ADR-0016 §6a, §7): what a box provider (local processes, Boat, later
 * Fly.io or Rift's own Firecracker fleet) must do for one box. Nothing vendor-specific crosses this
 * line: the manager knows a box only by Rift's id and the provider's opaque `externalId`.
 */
import type { BoxClass } from "./sizing.js";

export type BoxState = "running" | "starting" | "stopped" | "missing" | "error";

/** What a provider needs to bring a box up: Rift's id and the box agent's secret. */
export interface BoxSpec {
  boxId: string;
  agentToken: string;
  /** Set when re-creating a box the substrate lost: the old machine id (fresh idempotency). */
  replaces?: string | undefined;
  /**
   * The size class to create or start it at (dynamic sizing). Unset: the provider keeps the
   * current size (start) or uses its smallest (create). Providers without sizes ignore it.
   */
  size?: BoxClass | undefined;
}

/** What a create or start actually applied, when the provider knows (e.g. a refused resize). */
export interface BoxStarted {
  size?: BoxClass | undefined;
  /** The agent's token was gone after the resume and was installed again (OT-055). */
  tokenReinstalled?: true;
  /** The template's system files (agent unit, firewall, isolation config) were put back (OT-056). */
  systemRepaired?: true;
  /** The box agent was updated in place to this release's bundle (ADR-0037). */
  agentUpdated?: { to: string };
  /** An in-place update was needed but failed; the box runs its previous agent (ADR-0037). */
  agentUpdateFailed?: { to: string; step: string };
}

export interface BoxHandle {
  boxId: string;
  /** The provider's own machine id. */
  externalId: string;
}

/**
 * How to reach the box agent. `query` and `headers` hold route secrets some providers need (Boat:
 * the `_port_auth` cookie header); stored encrypted with the box secrets, never logged.
 */
export interface BoxAccess {
  url: string;
  workspaceRoot: string;
  query?: Readonly<Record<string, string>> | undefined;
  headers?: Readonly<Record<string, string>> | undefined;
}

/**
 * What the substrate charges and allows, for the fleet's cost cap and start limit (adaptive warm
 * window). The vendor's own figures live in its provider package, never in the manager.
 */
export interface BoxPricing {
  /** USD per running hour by class. A class without a price counts as free. */
  hourlyUsd: Readonly<Partial<Record<BoxClass, number>>>;
  /** Starts (create, resume) the account may make per 24 hours; undefined: no known limit. */
  startsPerDay?: number | undefined;
}

export interface BoxProvider {
  /** Stored with the box, e.g. `local` or `boat`. */
  readonly driver: string;
  /** Prices and start limit; absent for substrates that cost nothing (local processes). */
  readonly pricing?: BoxPricing | undefined;
  /**
   * True when `start` can bring a stopped box back at a different `spec.size` (Boat: resume with
   * a new type). Without it the manager never stops a running box to resize it.
   */
  readonly resizable?: boolean;
  /** Provision a new box running the box agent with `spec.agentToken`. Safe to retry. */
  create(spec: BoxSpec): Promise<{ externalId: string } & BoxStarted>;
  /** Wake a stopped box (cold start), at `spec.size` if set. Its workspace survives. */
  start(box: BoxHandle, spec: BoxSpec): Promise<BoxStarted | void>;
  /** Stop it; the workspace (sign-ins, CLI sessions) stays. */
  stop(box: BoxHandle): Promise<void>;
  /**
   * Delete it and its workspace for good. For household boxes only ever called by a person
   * (runbook). The one automatic caller is the worker for browser VMs (ADR-0025), a separate
   * provider instance whose VMs live for one task and hold nothing worth keeping.
   */
  destroy(box: BoxHandle): Promise<void>;
  status(box: BoxHandle): Promise<BoxState>;
  endpoint(box: BoxHandle): Promise<BoxAccess>;
  /** Push back the provider's own auto-stop deadline, if it has one. */
  keepAlive?(box: BoxHandle): Promise<void>;
}

export type BoxUnavailableReason =
  | "capacity"
  | "provider"
  | "unhealthy"
  | "error"
  | "no_box"
  /** Its family closed: the box is being deleted and never starts again. */
  | "closed";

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
