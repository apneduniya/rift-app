import { randomBytes, randomUUID } from "node:crypto";
import {
  type BoxEndpoint,
  type BoxHandle,
  boxHeaders,
  boxHealthy,
  type BoxProvider,
  boxUrl,
} from "@rift/box-manager";
import {
  type Database,
  browseSessionEnd,
  browseSessionStart,
  browseSessionsLost,
  browseSessionAllowed,
  browseSessionsSeen,
  browseSessionVm,
  withSystem,
} from "@rift/db";
import type { BrowseClient, BrowseOutcome } from "@rift/tools";
import { type BrowseStep, BrowseResultSchema } from "@rift/vault";

/**
 * Otie's browser for bookings (ADR-0033), as the toolhost runs it: one browser VM per person,
 * created on their first `open` through the browser box provider (the same one the worker uses for
 * school reads, ADR-0025), driven step by step, and destroyed when they close it, after
 * `idleMs` without a step, or after `maxMs` in all. The VM's token and route secrets stay in this
 * process's memory; the database holds only what is needed to find a lost VM (a restart) and to
 * count it against the fleet's starts and compute.
 */
export interface BrowserSessionsOptions {
  db: Database;
  provider: BoxProvider;
  /** VMs per family per 24 hours (default 20). */
  dailyLimit?: number;
  /** Sessions this toolhost holds at once (default 4). */
  maxLive?: number;
  idleMs?: number;
  maxMs?: number;
  bootTimeoutMs?: number;
  /** A step's timeout (navigation and settling included). */
  stepTimeoutMs?: number;
  fetch?: typeof fetch;
  /** Codes only: never URLs, page text or tokens. */
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

interface Live {
  id: string;
  userId: string;
  handle: BoxHandle;
  endpoint: BoxEndpoint;
  startedAt: number;
  lastUsed: number;
}

type Refused = Extract<BrowseOutcome, { ok: false }>;

/** A lost session is one not seen for this long; the holder heartbeats every minute. */
const LOST_AFTER_SECONDS = 180;

export class BrowserSessions implements BrowseClient {
  private readonly live = new Map<string, Live>();
  private readonly starting = new Map<string, Promise<Live | Refused>>();
  private readonly f: typeof fetch;
  private readonly log: (line: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly o: BrowserSessionsOptions) {
    this.f = o.fetch ?? fetch;
    this.log = o.log ?? (() => undefined);
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Heartbeats, idle and age limits, and the lost-VM sweep, every minute. */
  start(): this {
    this.timer ??= setInterval(() => void this.tick().catch(() => undefined), 60_000);
    this.timer.unref();
    void this.tick().catch(() => undefined);
    return this;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([...this.live.values()].map((s) => this.end(s, "shutdown")));
  }

  async step(userId: string, step: BrowseStep): Promise<BrowseOutcome> {
    const held = this.live.get(userId);
    if (held && this.expired(held)) await this.end(held, "expired");
    // Someone who stopped being a parent mid-session (ADR-0035) loses the browser now.
    const kept = this.live.get(userId);
    if (kept && !(await withSystem(this.o.db, (tx) => browseSessionAllowed(tx, userId)))) {
      await this.end(kept, "not_allowed");
      return { ok: false, error: "not_allowed" };
    }
    let s = this.live.get(userId);
    if (!s) {
      if (step.op !== "open") return { ok: false, error: "no_session" };
      const got = await this.begin(userId);
      if ("ok" in got) return got;
      s = got;
    }
    s.lastUsed = Date.now();
    try {
      const r = await this.f(boxUrl(s.endpoint, `/browse/${s.id}/steps`), {
        method: "POST",
        headers: { ...boxHeaders(s.endpoint), "content-type": "application/json" },
        body: JSON.stringify(step),
        signal: AbortSignal.timeout(this.o.stepTimeoutMs ?? 60_000),
      });
      if (r.status === 404) {
        // The runner closed it (its own idle limit) or restarted.
        await r.body?.cancel();
        await this.end(s, "runner_lost");
        return { ok: false, error: "no_session" };
      }
      if (!r.ok) {
        await r.body?.cancel();
        return { ok: false, error: "error" };
      }
      // From a VM that loaded untrusted pages: validated again here.
      const parsed = BrowseResultSchema.safeParse(await r.json());
      return parsed.success ? parsed.data : { ok: false, error: "error" };
    } catch (error) {
      const timeout = error instanceof Error && error.name === "TimeoutError";
      return { ok: false, error: timeout ? "timeout" : "error" };
    }
  }

  async close(userId: string): Promise<void> {
    const s = this.live.get(userId);
    if (s) await this.end(s, "closed");
  }

  private expired(s: Live): boolean {
    const now = Date.now();
    return (
      now - s.lastUsed > (this.o.idleMs ?? 15 * 60_000) ||
      now - s.startedAt > (this.o.maxMs ?? 30 * 60_000)
    );
  }

  /** One start per person at a time: a second `open` meanwhile waits for the first. */
  private begin(userId: string): Promise<Live | Refused> {
    const pending = this.starting.get(userId);
    if (pending) return pending;
    const p = this.create(userId).finally(() => this.starting.delete(userId));
    this.starting.set(userId, p);
    return p;
  }

  private async create(userId: string): Promise<Live | Refused> {
    if (this.live.size + this.starting.size >= (this.o.maxLive ?? 4))
      return { ok: false, error: "busy" };
    const id = randomUUID();
    const outcome = await withSystem(this.o.db, (tx) =>
      browseSessionStart(tx, id, userId, this.o.dailyLimit ?? 20),
    );
    if (outcome !== "ok") return { ok: false, error: outcome };
    let handle: BoxHandle | null = null;
    const t0 = Date.now();
    try {
      const agentToken = randomBytes(32).toString("hex");
      const created = await this.o.provider.create({ boxId: id, agentToken, size: "small" });
      handle = { boxId: id, externalId: created.externalId };
      await withSystem(this.o.db, (tx) =>
        browseSessionVm(tx, id, `${this.o.provider.driver}:${created.externalId}`),
      );
      const access = await this.o.provider.endpoint(handle);
      const endpoint: BoxEndpoint = { boxId: id, token: agentToken, ...access };
      const until = Date.now() + (this.o.bootTimeoutMs ?? 90_000);
      while (!(await boxHealthy(endpoint, 3_000, this.f))) {
        if (Date.now() > until) throw new Error("boot");
        await this.sleep(500);
      }
      const r = await this.f(boxUrl(endpoint, `/browse/${id}`), {
        method: "POST",
        headers: boxHeaders(endpoint),
        signal: AbortSignal.timeout(30_000),
      });
      await r.body?.cancel();
      if (!r.ok) throw new Error("start");
      const s: Live = {
        id,
        userId,
        handle,
        endpoint,
        startedAt: Date.now(),
        lastUsed: Date.now(),
      };
      this.live.set(userId, s);
      this.log(JSON.stringify({ event: "browse_vm_up", ms: Date.now() - t0 }));
      return s;
    } catch (error) {
      this.log(
        JSON.stringify({
          event: "browse_vm_failed",
          kind: error instanceof Error ? error.message.slice(0, 20) : "error",
        }),
      );
      if (handle) await this.o.provider.destroy(handle).catch(() => undefined);
      await withSystem(this.o.db, (tx) => browseSessionEnd(tx, id)).catch(() => undefined);
      return { ok: false, error: "unavailable" };
    }
  }

  private async end(s: Live, why: string): Promise<void> {
    if (this.live.get(s.userId) === s) this.live.delete(s.userId);
    await this.f(boxUrl(s.endpoint, `/browse/${s.id}`), {
      method: "DELETE",
      headers: boxHeaders(s.endpoint),
      signal: AbortSignal.timeout(5_000),
    })
      .then((r) => r.body?.cancel())
      .catch(() => undefined);
    // If the destroy fails, the row stays and the lost-VM sweep tries again.
    const destroyed = await this.o.provider
      .destroy(s.handle)
      .then(() => true)
      .catch(() => false);
    if (destroyed)
      await withSystem(this.o.db, (tx) => browseSessionEnd(tx, s.id)).catch(() => undefined);
    this.log(
      JSON.stringify({
        event: "browse_vm_down",
        why,
        minutes: Math.round((Date.now() - s.startedAt) / 60_000),
      }),
    );
  }

  private async tick(): Promise<void> {
    // A copy: `end` removes from the map.
    for (const s of Array.from(this.live.values()))
      if (this.expired(s)) await this.end(s, "expired");
    const held = [...this.live.values()].map((s) => s.id);
    await withSystem(this.o.db, (tx) => browseSessionsSeen(tx, held));
    const lost = await withSystem(this.o.db, (tx) => browseSessionsLost(tx, LOST_AFTER_SECONDS));
    for (const l of lost) {
      if (held.includes(l.id)) continue;
      const [driver, externalId] = splitRef(l.boxRef);
      // Another substrate's VM (a config change): not ours to destroy; left for its operator.
      if (driver && driver !== this.o.provider.driver) continue;
      if (externalId) {
        const ok = await this.o.provider
          .destroy({ boxId: l.id, externalId })
          .then(() => true)
          .catch(() => false);
        if (!ok) continue;
      }
      await withSystem(this.o.db, (tx) => browseSessionEnd(tx, l.id));
      this.log(JSON.stringify({ event: "browse_vm_swept" }));
    }
  }
}

function splitRef(ref: string | null): [string | null, string | null] {
  if (!ref) return [null, null];
  const i = ref.indexOf(":");
  return i < 0 ? [null, ref] : [ref.slice(0, i), ref.slice(i + 1)];
}
