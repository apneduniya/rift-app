import { randomBytes } from "node:crypto";
import { type BoxEndpoint, boxHealthy } from "./endpoint.js";
import { type BoxHandle, type BoxProvider, type BoxSpec, BoxUnavailable } from "./provider.js";
import type { Boxes, BoxRecord, BoxStore, SweepResult, TurnBox } from "./store.js";

/** Stop a box this long after its last use (ADR-0016 §4: 10-minute warm window). */
export const IDLE_STOP_MS = 10 * 60_000;
/**
 * Wake a stopped, signed-in box after this long, before the substrate drops a stopped disk (Boat
 * keeps a stopped sandbox's disk 14 days: https://docs.boat.dev/pricing.md).
 */
export const STALE_WAKE_MS = 12 * 24 * 60 * 60_000;
/** How long a cold start may take before the turn gives up (Boat resume: "a few seconds"). */
export const COLD_START_TIMEOUT_MS = 90_000;
/**
 * At most this many stale wakes per sweep: each is a substrate start, and user turns need the
 * start budget (Boat $20 plan: 12 starts a minute, https://docs.boat.dev/limits.md).
 */
export const STALE_WAKES_PER_SWEEP = 2;

export interface BoxManagerOptions {
  provider: BoxProvider;
  store: BoxStore;
  idleMs?: number;
  staleMs?: number;
  coldStartTimeoutMs?: number;
  /** Development only: where turns go when their household has no box (seeded users, fake plans). */
  fallback?: BoxEndpoint | undefined;
  healthy?: (endpoint: BoxEndpoint) => Promise<boolean>;
  newToken?: () => string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The box manager (ADR-0016 §1, §4): one box per household, created when a member first signs in,
 * started on demand when a turn arrives, stopped after `idleMs` without use, never destroyed on
 * its own. Provider-neutral: everything substrate-specific is behind `BoxProvider`.
 */
export class BoxManager implements Boxes {
  private readonly inFlight = new Map<string, Promise<BoxEndpoint>>();
  private readonly idleMs: number;
  private readonly staleMs: number;
  private readonly coldStartMs: number;
  private readonly healthy: (endpoint: BoxEndpoint) => Promise<boolean>;
  private readonly newToken: () => string;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: BoxManagerOptions) {
    this.idleMs = opts.idleMs ?? IDLE_STOP_MS;
    this.staleMs = opts.staleMs ?? STALE_WAKE_MS;
    this.coldStartMs = opts.coldStartTimeoutMs ?? COLD_START_TIMEOUT_MS;
    this.healthy = opts.healthy ?? ((e) => boxHealthy(e));
    this.newToken = opts.newToken ?? (() => randomBytes(32).toString("base64url"));
    this.now = opts.now ?? (() => new Date());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async forSignIn(userId: string): Promise<BoxEndpoint> {
    const record = await this.opts.store.ensureMine(userId, this.opts.provider.driver, () => ({
      agentToken: this.newToken(),
    }));
    return this.ready(record);
  }

  async forTurn(userId: string, provider: "claude" | "codex"): Promise<TurnBox | null> {
    const target = await this.opts.store.forTurn(userId, provider);
    const { fallback } = this.opts;
    if (!target) return fallback ? { endpoint: fallback, account: userId } : null;
    if (!target.box || target.box.driver !== this.opts.provider.driver) {
      if (fallback) return { endpoint: fallback, account: target.account };
      throw new BoxUnavailable("no_box", "the household has no box for this plan");
    }
    return { endpoint: await this.ready(target.box), account: target.account };
  }

  async release(endpoint: BoxEndpoint): Promise<void> {
    if (endpoint.boxId) await this.opts.store.touch(endpoint.boxId);
  }

  /** Idle stop, and a wake for signed-in boxes stopped so long the substrate might drop them. */
  async sweep(): Promise<SweepResult> {
    const result: SweepResult = { stopped: 0, woken: 0, failed: 0 };
    const now = this.now().getTime();
    for (const box of await this.opts.store.idle(new Date(now - this.idleMs))) {
      if (box.driver !== this.opts.provider.driver || !box.externalId) continue;
      const h = handle(box, box.externalId);
      try {
        await this.opts.provider.stop(h);
        await this.opts.store.save(box.id, { status: "stopped" });
        result.stopped++;
      } catch {
        // Already down (e.g. the substrate's own auto-stop)? Record it, so the stale wake sees it.
        const state = await this.opts.provider.status(h).catch(() => null);
        if (state === "stopped" || state === "missing") {
          await this.opts.store.save(box.id, { status: "stopped" });
          result.stopped++;
        } else result.failed++;
      }
    }
    const stale = await this.opts.store.stale(new Date(now - this.staleMs));
    for (const box of stale.slice(0, STALE_WAKES_PER_SWEEP)) {
      if (box.driver !== this.opts.provider.driver) continue;
      try {
        await this.ready(box); // touches it; the next sweeps stop it again after the idle window
        result.woken++;
      } catch {
        result.failed++;
      }
    }
    return result;
  }

  /**
   * Deletes a box and its workspace. Only for a person following the runbook: refused while a
   * household member has a plan sign-in in it, unless `force`.
   */
  async destroy(boxId: string, opts: { force?: boolean } = {}): Promise<void> {
    const box = await this.opts.store.get(boxId);
    if (!box || box.status === "destroyed") return;
    if (!opts.force && (await this.opts.store.signedIn(boxId)))
      throw new Error("box holds a plan sign-in; pass force to destroy it");
    if (box.externalId) await this.opts.provider.destroy(handle(box, box.externalId));
    await this.opts.store.save(boxId, { status: "destroyed" });
  }

  /** One wake per box at a time in this process; providers make create/start safe to repeat. */
  private ready(record: BoxRecord): Promise<BoxEndpoint> {
    let pending = this.inFlight.get(record.id);
    if (!pending) {
      pending = this.bringUp(record).finally(() => this.inFlight.delete(record.id));
      this.inFlight.set(record.id, pending);
    }
    return pending;
  }

  private async bringUp(record: BoxRecord): Promise<BoxEndpoint> {
    const { provider, store } = this.opts;
    const spec: BoxSpec = { boxId: record.id, agentToken: record.secrets.agentToken };

    // Warm path: recorded as running and the agent answers.
    if (record.status === "running" && record.endpoint && record.workspaceRoot) {
      const warm = endpointOf(record, record.endpoint, record.workspaceRoot, record.secrets.query);
      if (await this.healthy(warm)) return this.used(record.id, record.externalId, warm);
    }

    let externalId = record.externalId;
    try {
      if (!externalId) {
        externalId = (await provider.create(spec)).externalId;
        await store.save(record.id, { externalId, status: "running" });
      } else {
        const state = await provider.status(handle(record, externalId));
        // `starting`: another process is waking it; start() waits until it is up.
        if (state === "stopped" || state === "starting")
          await provider.start(handle(record, externalId), spec);
        else if (state === "missing") {
          // The substrate lost it (e.g. a stopped disk past retention): members sign in again.
          externalId = (await provider.create({ ...spec, replaces: externalId })).externalId;
          await store.save(record.id, { externalId, status: "running" });
        } else if (state === "error") {
          await store.save(record.id, { status: "error" });
          throw new BoxUnavailable("error", "the box is in an error state");
        }
      }
      const access = await provider.endpoint(handle(record, externalId));
      await store.save(record.id, {
        status: "running",
        endpoint: access.url,
        workspaceRoot: access.workspaceRoot,
        ...(sameQuery(access.query, record.secrets.query)
          ? {}
          : { secrets: { agentToken: spec.agentToken, query: access.query } }),
      });
      const endpoint = endpointOf(record, access.url, access.workspaceRoot, access.query);
      if (!(await this.waitHealthy(endpoint)))
        throw new BoxUnavailable("unhealthy", "the box agent did not answer after start");
      return await this.used(record.id, externalId, endpoint);
    } catch (error) {
      if (error instanceof BoxUnavailable) throw error;
      throw new BoxUnavailable("provider", "the box provider refused or failed", { cause: error });
    }
  }

  private async used(
    boxId: string,
    externalId: string | null,
    endpoint: BoxEndpoint,
  ): Promise<BoxEndpoint> {
    await this.opts.store.touch(boxId);
    // Best effort: a failed extension only means the provider's own safety stop comes sooner.
    if (externalId && this.opts.provider.keepAlive)
      await this.opts.provider.keepAlive({ boxId, externalId }).catch(() => undefined);
    return endpoint;
  }

  private async waitHealthy(endpoint: BoxEndpoint): Promise<boolean> {
    const deadline = this.now().getTime() + this.coldStartMs;
    for (let wait = 250; ; wait = Math.min(wait * 2, 2_000)) {
      if (await this.healthy(endpoint)) return true;
      if (this.now().getTime() + wait > deadline) return false;
      await this.sleep(wait);
    }
  }
}

function handle(record: BoxRecord, externalId: string): BoxHandle {
  return { boxId: record.id, externalId };
}

function endpointOf(
  record: BoxRecord,
  url: string,
  workspaceRoot: string,
  query: Readonly<Record<string, string>> | undefined,
): BoxEndpoint {
  return { boxId: record.id, url, token: record.secrets.agentToken, query, workspaceRoot };
}

function sameQuery(
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined,
): boolean {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}
