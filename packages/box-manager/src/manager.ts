import { randomBytes } from "node:crypto";
import { type BoxEndpoint, boxHealthy, boxRemoveAccount } from "./endpoint.js";
import { type BoxMetrics, boxBusy, boxMetrics } from "./metrics.js";
import {
  type BoxAccess,
  type BoxHandle,
  type BoxProvider,
  type BoxSpec,
  type BoxStarted,
  BoxUnavailable,
} from "./provider.js";
import {
  BOX_CLASSES,
  type BoxClass,
  type BoxNeed,
  chooseBoxClass,
  classRank,
  DEFAULT_LIMITS,
  nextUsage,
  RESIZE_MIN_INTERVAL_MS,
  ROUTINE_HORIZON_MS,
  type SizingDecision,
  type SizingLimits,
} from "./sizing.js";
import type { Boxes, BoxRecord, BoxStartRecord, BoxStore, SweepResult, TurnBox } from "./store.js";
import {
  type FleetState,
  type HouseholdActivity,
  monthProgress,
  shortestWindow,
  type WarmDecision,
  type WarmPolicy,
  warmWindow,
} from "./warm.js";

/**
 * Stop a box this long after its last use when no adaptive warm policy is set (ADR-0016 §4: the
 * original fixed 10-minute window). The services pass `warm` instead (warm.ts).
 */
export const IDLE_STOP_MS = 10 * 60_000;
/** The longest gap between health polls while a box comes up. */
export const HEALTH_POLL_MAX_MS = 500;
/** How long a household's activity counts stay cached in this process. */
export const ACTIVITY_CACHE_MS = 5 * 60_000;
/**
 * A run the start log left open (a crash, or the substrate's own auto-stop) counts at most this
 * long toward the cost cap: Boat's safety auto-stop is 30 minutes after the last use.
 */
export const MAX_OPEN_RUN_MS = 30 * 60_000;
/**
 * Wake a stopped, signed-in box after this long, before the substrate drops a stopped disk (Boat
 * keeps a stopped sandbox's disk 14 days: https://docs.boat.dev/pricing.md).
 */
export const STALE_WAKE_MS = 12 * 24 * 60 * 60_000;
/** How often a start still waiting for health touches its box, well inside the night window. */
export const HEALTH_TOUCH_MS = 20_000;
/** How long a cold start may take before the turn gives up (Boat resume: "a few seconds"). */
export const COLD_START_TIMEOUT_MS = 90_000;
/**
 * At most this many stale wakes per sweep: each is a substrate start, and user turns need the
 * start budget (Boat $20 plan: 12 starts a minute, https://docs.boat.dev/limits.md).
 */
export const STALE_WAKES_PER_SWEEP = 2;
/**
 * The class assumed for a box last started before dynamic sizing (no class recorded): the fixed
 * size decided on 2026-10-17 (Boat `default`).
 */
export const ASSUMED_CLASS: BoxClass = "standard";

/** A sizing event, logged for cost reporting. Ids and codes only, never content. */
export type BoxSizeEvent =
  | ({ event: "box_start"; boxId: string } & BoxStartRecord)
  /** A resume found the agent's token gone and installed it again (OT-055). */
  | { event: "box_token_reinstalled"; boxId: string; driver: string }
  /** A resume found the template's system files gone and put them back (OT-056). */
  | { event: "box_system_repaired"; boxId: string; driver: string }
  | { event: "box_agent_updated"; boxId: string; to: string }
  | {
      event: "box_agent_update_failed";
      boxId: string;
      to: string;
      step: string;
    }
  | {
      event: "box_resize_skipped";
      boxId: string;
      driver: string;
      class: BoxClass;
      want: BoxClass;
      why: "busy" | "rate_limited" | "no_metrics";
    }
  | { event: "box_stop_skipped"; boxId: string; driver: string; why: "busy" }
  | ({ event: "box_stop"; boxId: string; driver: string; idleMs: number } & WarmDecision)
  | {
      event: "box_destroy_skipped";
      boxId: string;
      driver: string;
      why: "busy" | "no_metrics" | "waking";
    }
  | { event: "box_destroyed"; boxId: string; driver: string }
  /** The provider's delete failed; retried after a backoff (operators: `boxes.destroy_error`). */
  | { event: "box_destroy_failed"; boxId: string; driver: string; attempts: number; error: string };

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
  /** BOX_MIN_CLASS / BOX_MAX_CLASS. */
  limits?: SizingLimits;
  resizeMinIntervalMs?: number;
  /** The box agent's `GET /metrics` (test seam). */
  metrics?: (endpoint: BoxEndpoint) => Promise<BoxMetrics | null>;
  /** Sizing events (default: one JSON line on stdout). */
  log?: (event: BoxSizeEvent) => void;
  /** Adaptive warm window (warm.ts). Unset: every box stops `idleMs` after its last use. */
  warm?: WarmPolicy | undefined;
  /** The fleet's monthly box budget in USD, for the warm window's cost cap. Unset: no cap. */
  monthlyBudgetUsd?: number | undefined;
  /** The box agent's `POST /accounts/remove` (test seam). */
  removeAccount?: (endpoint: BoxEndpoint, account: string) => Promise<boolean>;
}

/**
 * The box manager (ADR-0016 §1, §4): one box per household, created when a member first signs in,
 * started on demand when a turn arrives, stopped after `idleMs` without use, and deleted through
 * the provider only when its family closes (ADR-0021 as built), never otherwise on its own. Each start picks a size class (dynamic sizing, ADR-0016 2026-10-18). Provider-neutral:
 * everything substrate-specific is behind `BoxProvider`.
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
  private readonly limits: SizingLimits;
  private readonly resizeMs: number;
  private readonly metrics: (endpoint: BoxEndpoint) => Promise<BoxMetrics | null>;
  private readonly log: (event: BoxSizeEvent) => void;
  private readonly activityCache = new Map<
    string,
    { at: number; activity: HouseholdActivity | null }
  >();
  private readonly removeAccount: (endpoint: BoxEndpoint, account: string) => Promise<boolean>;

  constructor(private readonly opts: BoxManagerOptions) {
    this.idleMs = opts.idleMs ?? IDLE_STOP_MS;
    this.staleMs = opts.staleMs ?? STALE_WAKE_MS;
    this.coldStartMs = opts.coldStartTimeoutMs ?? COLD_START_TIMEOUT_MS;
    this.healthy = opts.healthy ?? ((e) => boxHealthy(e));
    this.newToken = opts.newToken ?? (() => randomBytes(32).toString("base64url"));
    this.now = opts.now ?? (() => new Date());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.limits = opts.limits ?? DEFAULT_LIMITS;
    this.resizeMs = opts.resizeMinIntervalMs ?? RESIZE_MIN_INTERVAL_MS;
    // Short: the sweep reads boxes one at a time, and an unreachable agent only means "unknown".
    this.metrics = opts.metrics ?? ((e) => boxMetrics(e, 1_500));
    this.log = opts.log ?? ((e) => process.stdout.write(`${JSON.stringify(e)}\n`));
    this.removeAccount = opts.removeAccount ?? ((e, a) => boxRemoveAccount(e, a));
  }

  async forSignIn(userId: string, need: BoxNeed = { work: "sign_in" }): Promise<BoxEndpoint> {
    const record = await this.opts.store.ensureMine(userId, this.opts.provider.driver, () => ({
      agentToken: this.newToken(),
    }));
    return this.ready(record, need);
  }

  async forTurn(
    userId: string,
    provider: "claude" | "codex",
    need?: BoxNeed,
  ): Promise<TurnBox | null> {
    const target = await this.opts.store.forTurn(userId, provider);
    const { fallback } = this.opts;
    if (!target) return fallback ? { endpoint: fallback, account: userId } : null;
    if (!target.box || target.box.driver !== this.opts.provider.driver) {
      if (fallback) return { endpoint: fallback, account: target.account };
      throw new BoxUnavailable("no_box", "the household has no box for this plan");
    }
    return { endpoint: await this.ready(target.box, need), account: target.account };
  }

  async release(endpoint: BoxEndpoint): Promise<void> {
    if (endpoint.boxId) await this.opts.store.touch(endpoint.boxId);
  }

  /**
   * Leaving a family (ADR-0021 as built): removes the waiting sign-ins from a running box now.
   * A box that isn't running keeps them until it next starts (`bringUp` removes them then).
   */
  async removeSignIns(boxId: string): Promise<number> {
    const box = await this.opts.store.get(boxId);
    if (!box || box.status !== "running" || box.driver !== this.opts.provider.driver) return 0;
    if (!box.endpoint || !box.workspaceRoot) return 0;
    return this.flushRemovals(
      box.id,
      endpointOf(box, box.endpoint, box.workspaceRoot, box.secrets),
    );
  }

  /**
   * Removals first (before an idle stop puts them off), then idle stop once each box's warm
   * window has passed, and a wake for signed-in boxes stopped so long the substrate might drop
   * them.
   */
  async sweep(): Promise<SweepResult> {
    const result: SweepResult = { stopped: 0, woken: 0, failed: 0, destroyed: 0 };
    const now = this.now().getTime();
    for (const box of await this.opts.store.withRemovals()) {
      if (box.driver !== this.opts.provider.driver || !box.endpoint || !box.workspaceRoot) continue;
      const e = endpointOf(box, box.endpoint, box.workspaceRoot, box.secrets);
      if (await this.healthy(e)) await this.flushRemovals(box.id, e);
    }
    // After the removals: a running box of a closed family loses the closer's sign-in first.
    await this.destroyClosed(result);
    const warm = this.opts.warm;
    const candidates = await this.opts.store.idle(
      new Date(now - (warm ? shortestWindow(warm) : this.idleMs)),
    );
    const fleet = warm && candidates.length > 0 ? await this.fleet() : null;
    for (const box of candidates) {
      // Still starting in this process: a health wait can outlast the night window (OT-049).
      if (box.driver !== this.opts.provider.driver || !box.externalId || this.inFlight.has(box.id))
        continue;
      const idleMs = now - box.lastUsedAt.getTime();
      const window: WarmDecision = warm
        ? warmWindow(new Date(now), await this.activity(box, warm), fleet, warm)
        : { ms: this.idleMs, reason: "quiet" };
      if (idleMs < window.ms) continue;
      const h = handle(box, box.externalId);
      // Keep the run's memory before the stop (a resume starts the counters over), and leave a
      // box alone while something runs in it: a long turn touches the box only when it ends.
      const m = await this.observe(box);
      if (m && boxBusy(m)) {
        await this.opts.store.touch(box.id);
        this.log({ event: "box_stop_skipped", boxId: box.id, driver: box.driver, why: "busy" });
        continue;
      }
      try {
        await this.opts.provider.stop(h);
        await this.stopped(box.id);
        result.stopped++;
        this.log({ event: "box_stop", boxId: box.id, driver: box.driver, idleMs, ...window });
      } catch {
        // Already down (e.g. the substrate's own auto-stop)? Record it, so the stale wake sees it.
        const state = await this.opts.provider.status(h).catch(() => null);
        if (state === "stopped" || state === "missing") {
          await this.stopped(box.id);
          result.stopped++;
        } else result.failed++;
      }
    }
    const stale = await this.opts.store.stale(new Date(now - this.staleMs));
    for (const box of stale.slice(0, STALE_WAKES_PER_SWEEP)) {
      if (box.driver !== this.opts.provider.driver) continue;
      try {
        // Touches it; the next sweeps stop it again after the idle window. Only a wake: ask small.
        await this.ready(box, { needs: "small" });
        result.woken++;
      } catch {
        result.failed++;
      }
    }
    return result;
  }

  /**
   * Boxes of closed families (ADR-0021 as built): deleted through the provider, never woken for
   * it. A running box waits while anything runs in it, or while its agent can't say (the idle
   * stop takes it down, and the next sweep deletes it). A failure is recorded with a short code
   * and logged; the store retries it after a backoff.
   */
  private async destroyClosed(result: SweepResult): Promise<void> {
    const { provider, store } = this.opts;
    for (const box of await store.toDestroy()) {
      if (box.driver !== provider.driver) continue;
      const skip = (why: "busy" | "no_metrics" | "waking") =>
        this.log({ event: "box_destroy_skipped", boxId: box.id, driver: box.driver, why });
      if (this.inFlight.has(box.id)) {
        skip("waking");
        continue;
      }
      if (box.status === "running") {
        const m = await this.observe(box);
        if (!m) {
          skip("no_metrics");
          continue;
        }
        if (boxBusy(m)) {
          skip("busy");
          continue;
        }
      }
      try {
        if (box.externalId) await provider.destroy(handle(box, box.externalId));
        await store.destroyed(box.id);
        this.log({ event: "box_destroyed", boxId: box.id, driver: box.driver });
        result.destroyed++;
      } catch (error) {
        const code = errorCode(error);
        const attempts = await store.destroyFailed(box.id, code).catch(() => 0);
        this.log({
          event: "box_destroy_failed",
          boxId: box.id,
          driver: box.driver,
          attempts,
          error: code,
        });
        result.failed++;
      }
    }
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

  /**
   * One wake per box at a time in this process; providers make create/start safe to repeat. A
   * caller that joins a wake already under way gets the box at the size that wake chose.
   */
  private ready(record: BoxRecord, need?: BoxNeed): Promise<BoxEndpoint> {
    let pending = this.inFlight.get(record.id);
    if (!pending) {
      pending = this.bringUp(record, need).finally(() => this.inFlight.delete(record.id));
      this.inFlight.set(record.id, pending);
    }
    return pending;
  }

  private async bringUp(record: BoxRecord, need?: BoxNeed): Promise<BoxEndpoint> {
    const { provider, store } = this.opts;
    const spec: BoxSpec = { boxId: record.id, agentToken: record.secrets.agentToken };
    let resize = false;

    try {
      if (record.destroyRequestedAt || record.status === "destroyed") throw closed();
      // Warm path: recorded as running and the agent answers.
      if (record.status === "running" && record.endpoint && record.workspaceRoot) {
        const warm = endpointOf(record, record.endpoint, record.workspaceRoot, record.secrets);
        if (await this.healthy(warm)) {
          if (!(await this.resizeWarm(record, warm, need)))
            return await this.used(record.id, record.externalId, warm);
          resize = true; // stopped to change size: started again below at the class it needs
        }
      }

      // Before any create or start: a caller holding this record from before the family closed
      // must never bring the box back.
      const fresh = await store.get(record.id);
      if (!fresh || fresh.status === "destroyed" || fresh.destroyRequestedAt) throw closed();
      let externalId = record.externalId;
      if (!externalId) {
        const decision = await this.decide(record, need);
        const created = await provider.create({ ...spec, size: decision.class });
        externalId = created.externalId;
        await store.touch(record.id);
        await store.save(record.id, { externalId, status: "running" });
        await this.started(record, decision, created, false);
      } else {
        const h = handle(record, externalId);
        const state = resize ? "stopped" : await provider.status(h);
        if (state === "stopped") {
          const decision = await this.decide(record, need);
          // Ask for a size only when it changes: a plain resume need not wait for the stop to
          // finish, and one that lands while the box is still stopping can take back the same
          // machine (Boat: "A resume during `stopping` takes back the same machine, with no
          // restore", https://docs.boat.dev/snapshots/stop.md).
          const size = record.size === decision.class ? undefined : decision.class;
          const started = await provider.start(h, { ...spec, size });
          await this.started(record, decision, started, resize);
        } else if (state === "starting") {
          // Another process is waking it at the class it chose (and records it): wait for it.
          await provider.start(h, spec);
        } else if (state === "running") {
          // Up, yet its agent didn't answer the warm check: start it anyway, so the provider can
          // repair it. A Boat resume cut short before the token went in leaves a running box
          // whose agent never starts, and only a start checks the token (OT-055).
          this.logRepairs(record, await provider.start(h, spec));
        } else if (state === "missing") {
          // The substrate lost it (e.g. a stopped disk past retention): members sign in again.
          const decision = await this.decide(record, need);
          const created = await provider.create({
            ...spec,
            replaces: externalId,
            size: decision.class,
          });
          externalId = created.externalId;
          await store.touch(record.id);
          await store.save(record.id, { externalId, status: "running" });
          await this.started(record, decision, created, false);
        } else if (state === "error") {
          await store.save(record.id, { status: "error" });
          throw new BoxUnavailable("error", "the box is in an error state");
        }
      }
      const access = await provider.endpoint(handle(record, externalId));
      // Starting counts as used (OT-049): a sweep in another process would otherwise see a running
      // box last used long ago and stop it under the turn. Touched once the start has succeeded and
      // before the box is recorded as running (no gap), so a failed start leaves the stale wake's
      // clock alone.
      await store.touch(record.id);
      await store.save(record.id, {
        status: "running",
        endpoint: access.url,
        workspaceRoot: access.workspaceRoot,
        // New route secrets (or the old `?_token` form moving to a header): keep them, encrypted.
        ...(sameRoute(access, record.secrets)
          ? {}
          : {
              secrets: {
                agentToken: spec.agentToken,
                query: access.query,
                headers: access.headers,
              },
            }),
      });
      const endpoint = endpointOf(record, access.url, access.workspaceRoot, access);
      if (!(await this.waitHealthy(endpoint, record.id)))
        throw new BoxUnavailable("unhealthy", "the box agent did not answer after start");
      // Sign-ins of people who left the family while it was stopped go before anything runs.
      await this.flushRemovals(record.id, endpoint);
      return await this.used(record.id, externalId, endpoint);
    } catch (error) {
      if (error instanceof BoxUnavailable) throw error;
      throw new BoxUnavailable("provider", "the box provider refused or failed", { cause: error });
    }
  }

  /** The class for this start, from the caller's need, household work and the last run. */
  private async decide(record: BoxRecord, need: BoxNeed | undefined): Promise<SizingDecision> {
    const horizon = new Date(this.now().getTime() + ROUTINE_HORIZON_MS);
    const signals = await this.opts.store.signals(record.id, horizon);
    return chooseBoxClass({ need, signals, usage: record.usage }, this.limits);
  }

  private async started(
    record: BoxRecord,
    decision: SizingDecision,
    applied: BoxStarted | void,
    resize: boolean,
  ): Promise<void> {
    // The provider may have kept another size (e.g. Boat refuses to shrink onto a smaller disk).
    const cls = (applied && applied.size) || decision.class;
    const start: BoxStartRecord = {
      driver: record.driver,
      class: cls,
      reason: cls === decision.class ? decision.reason : "provider_kept",
      resize,
    };
    await this.opts.store.recordStart(record.id, start);
    this.log({ event: "box_start", boxId: record.id, ...start });
    this.logRepairs(record, applied);
  }

  /** What the provider had to put back in the box on this start (OT-055, OT-056). */
  private logRepairs(record: BoxRecord, applied: BoxStarted | void): void {
    if (!applied) return;
    if (applied.systemRepaired)
      this.log({ event: "box_system_repaired", boxId: record.id, driver: record.driver });
    if (applied.tokenReinstalled)
      this.log({ event: "box_token_reinstalled", boxId: record.id, driver: record.driver });
    if (applied.agentUpdated)
      this.log({ event: "box_agent_updated", boxId: record.id, ...applied.agentUpdated });
    if (applied.agentUpdateFailed)
      this.log({
        event: "box_agent_update_failed",
        boxId: record.id,
        ...applied.agentUpdateFailed,
      });
  }

  /**
   * A running box whose caller explicitly needs a bigger class: stop it, so the start that follows
   * picks the class. Never while anything runs in it (a stop drops memory), at most once per
   * `resizeMinIntervalMs` across processes, and only on providers that can resize. True when the
   * box was stopped; otherwise the caller runs at the current size.
   */
  private async resizeWarm(
    record: BoxRecord,
    warm: BoxEndpoint,
    need: BoxNeed | undefined,
  ): Promise<boolean> {
    const { provider, store } = this.opts;
    const want = need?.needs;
    if (!want || !provider.resizable || !record.externalId) return false;
    const current = record.size ?? ASSUMED_CLASS;
    const target = classRank(want) > classRank(this.limits.max) ? this.limits.max : want;
    if (classRank(target) <= classRank(current)) return false;
    const skip = (why: "busy" | "rate_limited" | "no_metrics"): false => {
      this.log({
        event: "box_resize_skipped",
        boxId: record.id,
        driver: record.driver,
        class: current,
        want: target,
        why,
      });
      return false;
    };
    const m = await this.metrics(warm).catch(() => null);
    if (!m) return skip("no_metrics");
    if (boxBusy(m)) return skip("busy");
    const since = new Date(this.now().getTime() - this.resizeMs);
    if (!(await store.claimResize(record.id, since))) return skip("rate_limited");
    await this.keepUsage(record, m);
    await provider.stop(handle(record, record.externalId));
    await this.stopped(record.id);
    return true;
  }

  private async stopped(boxId: string): Promise<void> {
    await this.opts.store.save(boxId, { status: "stopped" });
    // Best effort: a run left open counts at most MAX_OPEN_RUN_MS toward the cost cap.
    await this.opts.store.recordStop(boxId).catch(() => undefined);
  }

  /** The household's turn history for its warm window, cached for a few minutes. */
  private async activity(box: BoxRecord, p: WarmPolicy): Promise<HouseholdActivity | null> {
    const now = this.now().getTime();
    const hit = this.activityCache.get(box.id);
    // Reused only while nothing has used the box since it was read: a turn since then may be
    // the second of a conversation, which must keep the box awake.
    if (
      hit &&
      hit.at >= box.lastUsedAt.getTime() &&
      now - hit.at < Math.min(ACTIVITY_CACHE_MS, p.burstMs / 4)
    )
      return hit.activity;
    const activity = await this.opts.store
      .activity(box.id, new Date(now - p.lookbackDays * 86_400_000), new Date(now - p.burstMs))
      .catch(() => null);
    this.activityCache.set(box.id, { at: now, activity });
    return activity;
  }

  /** This month's box spend against the budget, and starts in the last day (once per sweep). */
  private async fleet(): Promise<FleetState | null> {
    const pricing = this.opts.provider.pricing;
    if (!pricing) return null;
    const now = this.now();
    const month = monthProgress(now);
    const usage = await this.opts.store
      .fleetUsage(month.start, new Date(now.getTime() - 86_400_000), MAX_OPEN_RUN_MS)
      .catch(() => null);
    if (!usage) return null;
    let spentUsd = 0;
    for (const cls of BOX_CLASSES)
      spentUsd += (usage.hoursByClass[cls] ?? 0) * (pricing.hourlyUsd[cls] ?? 0);
    return {
      spentUsd,
      budgetUsd: this.opts.monthlyBudgetUsd ?? null,
      monthElapsed: month.elapsed,
      startsLastDay: usage.starts,
      startsPerDay: pricing.startsPerDay ?? null,
    };
  }

  /** Reads the box agent's metrics and keeps them as the run's usage; null if unreadable. */
  private async observe(record: BoxRecord): Promise<BoxMetrics | null> {
    if (!record.endpoint || !record.workspaceRoot) return null;
    const e = endpointOf(record, record.endpoint, record.workspaceRoot, record.secrets);
    const m = await this.metrics(e).catch(() => null);
    if (m) await this.keepUsage(record, m);
    return m;
  }

  private async keepUsage(record: BoxRecord, m: BoxMetrics): Promise<void> {
    const usage = nextUsage(record.usage, {
      class: record.size ?? ASSUMED_CLASS,
      peakMemoryBytes: m.memory.peakUsedBytes,
      oomKills: m.oomKills,
      at: this.now(),
    });
    // Best effort: losing one run's figures only makes the next start's guess less informed.
    await this.opts.store.saveUsage(record.id, usage).catch(() => undefined);
  }

  private async used(
    boxId: string,
    externalId: string | null,
    endpoint: BoxEndpoint,
  ): Promise<BoxEndpoint> {
    await this.opts.store.touch(boxId);
    // Best effort and not awaited: a failed extension only means the provider's own safety stop
    // comes sooner, and waiting for it cost every turn a round trip (Boat PATCH 0.6–1.4 s from
    // Singapore, measured 2026-10-18).
    if (externalId && this.opts.provider.keepAlive)
      void this.opts.provider.keepAlive({ boxId, externalId }).catch(() => undefined);
    return endpoint;
  }

  /**
   * Best effort, never fails the caller: each waiting sign-in is removed through the box agent and
   * recorded; a failure stays queued for the next sweep or start.
   */
  private async flushRemovals(boxId: string, endpoint: BoxEndpoint): Promise<number> {
    const { store } = this.opts;
    const accounts = await store.removalsDue(boxId).catch(() => [] as string[]);
    let removed = 0;
    for (const account of accounts) {
      const ok = await this.removeAccount(endpoint, account).catch(() => false);
      await store.accountRemoved(boxId, account, ok).catch(() => undefined);
      if (ok) removed++;
    }
    return removed;
  }

  private async waitHealthy(endpoint: BoxEndpoint, boxId: string): Promise<boolean> {
    const deadline = this.now().getTime() + this.coldStartMs;
    let touched = this.now().getTime();
    // Short, flat polls: the agent comes up a few seconds after the machine is ready, and a 2 s
    // back-off used to add up to that much to every cold start. Health goes through the box's
    // route, not the provider's API, so it does not count against API rate limits.
    for (let wait = 250; ; wait = Math.min(wait * 2, HEALTH_POLL_MAX_MS)) {
      if (await this.healthy(endpoint)) return true;
      if (this.now().getTime() + wait > deadline) return false;
      await this.sleep(wait);
      // A wait can outlast the shortest warm window (night: 60 s; a cold start: up to 90 s).
      if (this.now().getTime() - touched >= HEALTH_TOUCH_MS) {
        await this.opts.store.touch(boxId);
        touched = this.now().getTime();
      }
    }
  }
}

/** A closed family's box: being deleted, never started again. */
function closed(): BoxUnavailable {
  return new BoxUnavailable("closed", "the family closed; its box is being deleted");
}

function handle(record: BoxRecord, externalId: string): BoxHandle {
  return { boxId: record.id, externalId };
}

function endpointOf(
  record: BoxRecord,
  url: string,
  workspaceRoot: string,
  route: Pick<BoxAccess, "query" | "headers">,
): BoxEndpoint {
  return {
    boxId: record.id,
    url,
    token: record.secrets.agentToken,
    query: route.query,
    headers: route.headers,
    workspaceRoot,
  };
}

type Route = Pick<BoxAccess, "query" | "headers">;
function sameRoute(a: Route, b: Route): boolean {
  return sameMap(a.query, b.query) && sameMap(a.headers, b.headers);
}

function sameMap(
  x: Readonly<Record<string, string>> | undefined,
  y: Readonly<Record<string, string>> | undefined,
): boolean {
  return JSON.stringify(x ?? {}) === JSON.stringify(y ?? {});
}

/** A provider error as a short code (name and HTTP status): never a message that may carry a URL. */
function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const parts = [error.name];
  if (error instanceof BoxUnavailable) parts.push(error.reason);
  const status = [error, error.cause]
    .map((e) => (e as { status?: unknown } | undefined)?.status)
    .find((x) => typeof x === "number");
  if (status !== undefined) parts.push(String(status));
  return parts.join(":");
}
