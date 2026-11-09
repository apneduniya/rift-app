import { describe, expect, it } from "vitest";
import { boxHeaders, boxRemoveAccount, boxUrl } from "./endpoint.js";
import { BoxManager, type BoxSizeEvent } from "./manager.js";
import type { BoxMetrics } from "./metrics.js";
import { parseMetrics } from "./metrics.js";
import { BoxUnavailable } from "./provider.js";
import type { BoxRecord } from "./store.js";
import type { SizingLimits } from "./sizing.js";
import { SharedBoxes } from "./shared.js";
import { FakeBoxProvider, MemoryBoxStore } from "./testing.js";
import { DEFAULT_WARM_POLICY, type HouseholdActivity, type WarmPolicy } from "./warm.js";

const GB = 1024 ** 3;
function metricsOf(
  over: { peak?: number; oom?: number; turns?: number; transcriptions?: number } = {},
): BoxMetrics {
  return {
    uptimeSeconds: 60,
    memory: { totalBytes: 4 * GB, usedBytes: GB, peakUsedBytes: over.peak ?? GB, peakPressure: 0 },
    oomKills: over.oom ?? 0,
    busy: { turns: over.turns ?? 0, transcriptions: over.transcriptions ?? 0, signIns: 0 },
  };
}

function setup(
  over: {
    healthy?: () => Promise<boolean>;
    fallback?: boolean;
    limits?: SizingLimits;
    warm?: WarmPolicy;
    monthlyBudgetUsd?: number;
    clock?: number;
  } = {},
) {
  const provider = new FakeBoxProvider();
  const store = new MemoryBoxStore();
  let clock = over.clock ?? Date.now();
  let token = 0;
  const events: BoxSizeEvent[] = [];
  /** What the box agent's /metrics answers; null: unreachable. */
  let metrics: BoxMetrics | null = null;
  store.now = () => new Date(clock);
  const manager = new BoxManager({
    provider,
    store,
    healthy: over.healthy ?? (async () => true),
    newToken: () => `token-${++token}`.padEnd(32, "x"),
    now: () => new Date(clock),
    sleep: async (ms) => void (clock += ms),
    metrics: async () => metrics,
    log: (e) => events.push(e),
    ...(over.limits ? { limits: over.limits } : {}),
    ...(over.warm ? { warm: over.warm } : {}),
    ...(over.monthlyBudgetUsd ? { monthlyBudgetUsd: over.monthlyBudgetUsd } : {}),
    ...(over.fallback
      ? { fallback: { boxId: null, url: "http://shared", token: "t", workspaceRoot: "/ws" } }
      : {}),
  });
  return {
    provider,
    store,
    manager,
    events,
    advance: (ms: number) => (clock += ms),
    setMetrics: (m: BoxMetrics | null) => (metrics = m),
    /** Make every box look idle past the warm window. */
    idle: () => {
      for (const b of store.boxes.values()) b.lastUsedAt = new Date(clock - 11 * 60_000);
    },
  };
}

describe("BoxManager (ADR-0016 §1a, §4)", () => {
  it("creates one box per household on first sign-in and reuses it", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha", "ravi");
    const a = await manager.forSignIn("asha");
    const r = await manager.forSignIn("ravi");
    expect(a.boxId).toBe(r.boxId);
    expect(a.url).toBe(`http://box-${a.boxId}`);
    expect(provider.ops()).toEqual(["create"]);
    // Its own token, not a global one.
    const other = await manager.forSignIn("solo");
    expect(other.boxId).not.toBe(a.boxId);
    expect(other.token).not.toBe(a.token);
  });

  it("routes turns to the household box and the plan owner's sign-in", async () => {
    const { store, manager } = setup();
    store.household("home-a", "asha", "ravi");
    store.household("home-b", "zoe");
    const box = await manager.forSignIn("asha");
    const zoeBox = await manager.forSignIn("zoe");
    store.plan("asha", "claude", true);
    store.plan("zoe", "claude");

    const ravi = await manager.forTurn("ravi", "claude");
    expect(ravi).toMatchObject({ account: "asha", endpoint: { boxId: box.boxId } });
    const zoe = await manager.forTurn("zoe", "claude");
    expect(zoe).toMatchObject({ account: "zoe", endpoint: { boxId: zoeBox.boxId } });
    expect(await manager.forTurn("ravi", "codex")).toBeNull();
  });

  it("starts a stopped box on demand and stops idle boxes, never destroying them", async () => {
    const { provider, store, manager, advance } = setup();
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    store.plan("asha", "claude");
    advance(11 * 60_000);
    // Last used 11 minutes ago: past the idle window, nowhere near stale.
    for (const b of store.boxes.values()) b.lastUsedAt = new Date(Date.now() - 60_000);
    expect(await manager.sweep()).toEqual({ stopped: 1, woken: 0, failed: 0, destroyed: 0 });
    expect([...store.boxes.values()][0]?.status).toBe("stopped");

    const turn = await manager.forTurn("asha", "claude");
    expect(turn?.endpoint.url).toMatch(/^http:\/\/box-/);
    expect(provider.ops()).toEqual(["create", "stop", "start"]);
    expect([...store.boxes.values()][0]?.status).toBe("running");
    expect(provider.ops()).not.toContain("destroy");
  });

  it("never stops a box that is still starting, from another process's sweep (OT-049)", async () => {
    // The worker's sweep ran while the gateway's start waited for health, saw a running box last
    // used an hour ago and stopped it: the turn failed with box_unhealthy (staging, 2026-11-05).
    let sweeper: BoxManager | undefined;
    let polls = 0;
    const { provider, store, manager, advance } = setup({
      healthy: async () => {
        if (++polls === 2) await sweeper?.sweep();
        return polls > 2;
      },
    });
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    store.plan("asha", "claude");
    sweeper = new BoxManager({
      provider,
      store,
      healthy: async () => true,
      now: () => store.now(),
      metrics: async () => null,
      log: () => {},
    });
    const box = [...store.boxes.values()][0]!;
    box.status = "stopped";
    for (const [id] of provider.state) provider.state.set(id, "stopped");
    advance(60 * 60_000);
    box.lastUsedAt = new Date(Date.now() - 60 * 60_000);
    polls = 0;

    expect(await manager.forTurn("asha", "claude")).not.toBeNull();
    expect(provider.ops()).toEqual(["create", "start"]);
    expect(store.boxes.get(box.id)?.status).toBe("running");
  });

  it("never stops a box its own process is still starting, however long the health wait", async () => {
    let self: BoxManager | undefined;
    let polls = 0;
    const { provider, store, manager, idle } = setup({
      healthy: async () => {
        if (++polls === 2 && self) {
          idle(); // a wait past the idle window (the night window is 60 s, a cold start up to 90 s)
          await self.sweep();
        }
        return polls > 2;
      },
    });
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    store.plan("asha", "claude");
    const box = [...store.boxes.values()][0]!;
    box.status = "stopped";
    for (const [id] of provider.state) provider.state.set(id, "stopped");
    self = manager;
    polls = 0;

    expect(await manager.forTurn("asha", "claude")).not.toBeNull();
    expect(provider.ops()).toEqual(["create", "start"]);
  });

  it("keeps touching a box through a long health wait, past the night window (OT-049)", async () => {
    // Another process sweeps with a 60 s window while this start waits 70 s for health.
    let sweeper: BoxManager | undefined;
    let swept = false;
    let started = 0;
    const { provider, store, manager } = setup({
      healthy: async () => {
        const waited = store.now().getTime() - started;
        if (sweeper && !swept && waited > 65_000) {
          swept = true;
          await sweeper.sweep();
        }
        return waited > 70_000;
      },
    });
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    store.plan("asha", "claude");
    const box = [...store.boxes.values()][0]!;
    box.status = "stopped";
    for (const [id] of provider.state) provider.state.set(id, "stopped");
    sweeper = new BoxManager({
      provider,
      store,
      idleMs: 60_000,
      healthy: async () => true,
      now: () => store.now(),
      metrics: async () => null,
      log: () => {},
    });
    started = store.now().getTime();

    expect(await manager.forTurn("asha", "claude")).not.toBeNull();
    expect(swept).toBe(true);
    expect(provider.ops()).toEqual(["create", "start"]);
  });

  it("retries a failed stale wake on the next sweep: a failed start doesn't count as a use", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    store.plan("asha", "claude");
    const box = [...store.boxes.values()][0]!;
    box.status = "stopped";
    box.lastUsedAt = new Date(0);
    for (const [id] of provider.state) provider.state.set(id, "stopped");
    const start = provider.start.bind(provider);
    provider.start = async () => {
      throw new Error("provider 503");
    };
    expect((await manager.sweep()).failed).toBe(1);
    provider.start = start;
    expect((await manager.sweep()).woken).toBe(1);
  });

  it("wakes a signed-in box stopped for days, before the substrate drops its disk", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha");
    store.household("home-b", "empty");
    await manager.forSignIn("asha");
    await manager.forSignIn("empty");
    store.plan("asha", "claude");
    for (const b of store.boxes.values()) {
      b.status = "stopped";
      b.lastUsedAt = new Date(0);
    }
    for (const [id] of provider.state) provider.state.set(id, "stopped");
    const result = await manager.sweep();
    expect(result.woken).toBe(1);
    expect(provider.ops().filter((o) => o === "start")).toHaveLength(1);
  });

  it("recreates a box the substrate lost, and reports an unhealthy one as unavailable", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha");
    const first = await manager.forSignIn("asha");
    provider.state.clear(); // lost
    for (const b of store.boxes.values()) b.status = "stopped";
    const again = await manager.forSignIn("asha");
    expect(again.boxId).toBe(first.boxId);
    expect(provider.ops()).toEqual(["create", "create"]);
    // A re-creation names the lost machine, so the provider uses a fresh idempotency key.
    expect(provider.specs.map((s) => s.replaces)).toEqual([undefined, "fake-1"]);

    const sick = setup({ healthy: async () => false });
    sick.store.household("home-x", "x");
    const err = await sick.manager.forSignIn("x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BoxUnavailable);
    expect((err as BoxUnavailable).reason).toBe("unhealthy");
  });

  it("records a box the substrate already stopped, and caps stale wakes per sweep", async () => {
    const { provider, store, manager } = setup();
    for (const u of ["a", "b", "c", "d"]) {
      store.household(`home-${u}`, u);
      await manager.forSignIn(u);
      store.plan(u, "claude");
    }
    provider.failStop = true;
    for (const [id] of provider.state) provider.state.set(id, "stopped"); // stopped on its own
    for (const b of store.boxes.values()) b.lastUsedAt = new Date(Date.now() - 20 * 60_000);
    const first = await manager.sweep();
    expect(first.stopped).toBe(4);
    expect([...store.boxes.values()].every((b) => b.status === "stopped")).toBe(true);

    provider.failStop = false;
    for (const b of store.boxes.values()) b.lastUsedAt = new Date(0);
    const second = await manager.sweep();
    expect(second.woken).toBe(2);
  });

  it("brings a box up once when sign-in and a turn race", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha");
    store.plan("asha", "claude");
    const created = await manager.forSignIn("asha");
    for (const b of store.boxes.values()) b.status = "stopped";
    provider.state.set("fake-1", "stopped");
    const [x, y] = await Promise.all([
      manager.forSignIn("asha"),
      manager.forTurn("asha", "claude"),
    ]);
    expect(x.boxId).toBe(created.boxId);
    expect(y?.endpoint.boxId).toBe(created.boxId);
    expect(provider.ops().filter((o) => o === "start")).toHaveLength(1);
  });

  it("uses the development fallback only for turns without a household box", async () => {
    const { store, manager } = setup({ fallback: true });
    store.household("home-a", "priya");
    expect(await manager.forTurn("priya", "claude")).toMatchObject({
      account: "priya",
      endpoint: { url: "http://shared" },
    });
    const noFallback = setup();
    noFallback.store.household("home-b", "arjun");
    noFallback.store.plan("arjun", "claude");
    await expect(noFallback.manager.forTurn("arjun", "claude")).rejects.toBeInstanceOf(
      BoxUnavailable,
    );
  });

  it("refuses to destroy a box that holds a sign-in unless forced", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha");
    const box = await manager.forSignIn("asha");
    store.plan("asha", "claude");
    await expect(manager.destroy(box.boxId ?? "")).rejects.toThrow(/sign-in/);
    await manager.destroy(box.boxId ?? "", { force: true });
    expect(provider.ops()).toContain("destroy");
  });
});

/** asha's household box, signed in and running at `small`, with her own plan. */
async function running(over: Parameters<typeof setup>[0] = {}) {
  const s = setup(over);
  s.store.household("home-a", "asha");
  const box = await s.manager.forSignIn("asha");
  s.store.plan("asha", "claude");
  return { ...s, boxId: box.boxId ?? "" };
}
const startsOf = (store: MemoryBoxStore) =>
  store.starts.map((st) => [st.class, st.reason, st.resize]);

describe("BoxManager dynamic sizing (ADR-0016, 2026-10-18)", () => {
  it("picks the class on every start and records it with the reason", async () => {
    const { provider, store, manager, idle } = await running();
    expect(provider.sizes()).toEqual(["small"]); // sign-in: plain work
    idle();
    await manager.sweep();
    // A voice note to hand over: the next start is `standard`.
    await manager.forTurn("asha", "claude", { work: "transcription" });
    idle();
    await manager.sweep();
    await manager.forTurn("asha", "claude");
    expect(provider.ops()).toEqual(["create", "stop", "start", "stop", "start"]);
    expect(provider.sizes()).toEqual(["small", "standard", "small"]);
    expect(startsOf(store)).toEqual([
      ["small", "chat", false],
      ["standard", "transcription", false],
      ["small", "chat", false],
    ]);
  });

  it("starts standard after a run whose peak memory crowded small, and keeps OOM history", async () => {
    const { provider, store, manager, idle, setMetrics, boxId } = await running();
    setMetrics(metricsOf({ peak: 3 * GB }));
    idle();
    await manager.sweep();
    expect(store.boxes.get(boxId)?.usage).toMatchObject({
      class: "small",
      peakMemoryBytes: 3 * GB,
    });
    await manager.forTurn("asha", "claude");
    expect(store.starts.at(-1)).toMatchObject({ class: "standard", reason: "peak_memory" });

    // Two runs in a row with OOM kills at standard: the next start is large.
    for (let i = 0; i < 2; i++) {
      setMetrics(metricsOf({ peak: 7.5 * GB, oom: 1 }));
      idle();
      await manager.sweep();
      await manager.forTurn("asha", "claude");
    }
    expect(store.starts.at(-1)).toMatchObject({ class: "large", reason: "repeated_oom" });
    expect(provider.sizes().at(-1)).toBe("large");
  });

  it("uses pending household work and the BOX_MIN/MAX_CLASS caps", async () => {
    const { store, manager, idle } = await running({ limits: { min: "small", max: "standard" } });
    idle();
    await manager.sweep();
    store.signalsFor = { ...store.signalsFor, pendingTranscriptions: 2 };
    await manager.forTurn("asha", "claude", { needs: "large" });
    expect(store.starts.at(-1)).toMatchObject({ class: "standard", reason: "max_class" });
  });

  it("records the size the provider kept when it refused the one asked for", async () => {
    const { provider, store, manager, idle } = await running();
    idle();
    await manager.sweep();
    provider.keepSize = "standard";
    await manager.forTurn("asha", "claude");
    expect(store.starts.at(-1)).toMatchObject({ class: "standard", reason: "provider_kept" });
  });

  it("logs a resume that had to install the agent's token again (OT-055)", async () => {
    const { provider, manager, events, idle, boxId } = await running();
    idle();
    await manager.sweep();
    provider.tokenReinstalled = true;
    await manager.forTurn("asha", "claude");
    expect(events.filter((e) => e.event !== "box_stop").map((e) => e.event)).toEqual([
      "box_start",
      "box_start",
      "box_token_reinstalled",
    ]);
    expect(events.at(-1)).toEqual({ event: "box_token_reinstalled", boxId, driver: "fake" });
  });

  it("logs a resume that had to put back the box's system files (OT-056)", async () => {
    const { provider, manager, events, idle, boxId } = await running();
    idle();
    await manager.sweep();
    provider.systemRepaired = true;
    provider.tokenReinstalled = true;
    await manager.forTurn("asha", "claude");
    expect(events.slice(-2)).toEqual([
      { event: "box_system_repaired", boxId, driver: "fake" },
      { event: "box_token_reinstalled", boxId, driver: "fake" },
    ]);
  });

  it("starts a running box whose agent doesn't answer, so the provider can repair it (OT-055)", async () => {
    // A resume cut short before the token went in: Boat says running, the agent never started.
    let answers = true;
    const { provider, manager, events, boxId } = await running({ healthy: async () => answers });
    answers = false;
    const start = provider.start.bind(provider);
    provider.start = async (h, spec) => {
      const r = await start(h, spec);
      answers = true; // the token is back and the agent with it
      return { ...r, tokenReinstalled: true };
    };
    const turn = await manager.forTurn("asha", "claude");
    expect(turn?.endpoint.boxId).toBe(boxId);
    expect(provider.ops()).toEqual(["create", "start"]);
    expect(events.at(-1)).toEqual({ event: "box_token_reinstalled", boxId, driver: "fake" });
  });

  it("resizes an idle running box up for an explicit need: stop, then start at the class", async () => {
    const { provider, store, manager, events, setMetrics, boxId } = await running();
    provider.resizable = true;
    setMetrics(metricsOf({ peak: 1.5 * GB }));
    const turn = await manager.forTurn("asha", "claude", { needs: "standard", work: "long_job" });
    expect(turn?.endpoint.boxId).toBe(boxId);
    expect(provider.ops()).toEqual(["create", "stop", "start"]);
    expect(provider.sizes()).toEqual(["small", "standard"]);
    expect(startsOf(store).at(-1)).toEqual(["standard", "needs", true]);
    // The run before the stop is kept (a resume starts the counters over).
    expect(store.boxes.get(boxId)?.usage?.peakMemoryBytes).toBe(1.5 * GB);
    expect(events.map((e) => e.event)).toEqual(["box_start", "box_start"]);
    // Already big enough: a smaller need never shrinks a running box.
    await manager.forTurn("asha", "claude", { needs: "small" });
    expect(provider.ops()).toHaveLength(3);
  });

  it("never stops a box with a turn, a voice note or a sign-in in flight", async () => {
    const { provider, manager, events, setMetrics } = await running();
    provider.resizable = true;
    for (const busy of [{ turns: 1 }, { transcriptions: 1 }]) {
      setMetrics(metricsOf(busy));
      const turn = await manager.forTurn("asha", "claude", { needs: "large" });
      expect(turn).not.toBeNull(); // runs at the current size
    }
    const signingIn = metricsOf();
    signingIn.busy.signIns = 1;
    setMetrics(signingIn);
    await manager.forTurn("asha", "claude", { needs: "large" });
    // No metrics (agent too old or unreachable): no resize either.
    setMetrics(null);
    await manager.forTurn("asha", "claude", { needs: "large" });
    expect(provider.ops()).toEqual(["create"]);
    expect(
      events.filter((e) => e.event === "box_resize_skipped").map((e) => "why" in e && e.why),
    ).toEqual(["busy", "busy", "busy", "no_metrics"]);
  });

  it("resizes a box at most once per 10 minutes", async () => {
    const { provider, manager, events, setMetrics, advance } = await running();
    provider.resizable = true;
    setMetrics(metricsOf());
    await manager.forTurn("asha", "claude", { needs: "standard" });
    advance(5 * 60_000);
    await manager.forTurn("asha", "claude", { needs: "large" });
    expect(provider.sizes()).toEqual(["small", "standard"]);
    expect(events.at(-1)).toMatchObject({ event: "box_resize_skipped", why: "rate_limited" });
    advance(6 * 60_000);
    await manager.forTurn("asha", "claude", { needs: "large" });
    expect(provider.sizes()).toEqual(["small", "standard", "large"]);
  });

  it("never resizes a running box on a provider without sizes", async () => {
    const { provider, manager, setMetrics } = await running();
    setMetrics(metricsOf());
    await manager.forTurn("asha", "claude", { needs: "large" });
    expect(provider.ops()).toEqual(["create"]);
  });

  it("leaves a box that still has a turn running when its idle window passes", async () => {
    const { provider, store, manager, events, idle, setMetrics, boxId } = await running();
    setMetrics(metricsOf({ turns: 1 }));
    idle();
    expect(await manager.sweep()).toEqual({ stopped: 0, woken: 0, failed: 0, destroyed: 0 });
    expect(provider.ops()).toEqual(["create"]);
    expect(store.boxes.get(boxId)?.status).toBe("running");
    expect(events.at(-1)).toMatchObject({ event: "box_stop_skipped", why: "busy" });
  });

  it("moves a route secret from the query to a header on the next start, kept with the secrets", async () => {
    const { provider, store, manager, idle, boxId } = await running();
    // A box saved before the fix: Boat's route token as `?_token=`.
    const box = store.boxes.get(boxId);
    if (box)
      store.boxes.set(boxId, { ...box, secrets: { ...box.secrets, query: { _token: "r" } } });
    idle();
    await manager.sweep();
    provider.route = { headers: { cookie: "_port_auth=r" } };
    const turn = await manager.forTurn("asha", "claude");
    expect(turn?.endpoint).toMatchObject({ headers: { cookie: "_port_auth=r" }, query: undefined });
    expect(boxUrl(turn?.endpoint ?? { url: "http://x" }, "/health")).not.toContain("_token");
    expect(boxHeaders(turn?.endpoint ?? { token: "" })).toMatchObject({ cookie: "_port_auth=r" });
    expect(store.boxes.get(boxId)?.secrets).toEqual({
      agentToken: box?.secrets.agentToken,
      query: undefined,
      headers: { cookie: "_port_auth=r" },
    });
    // The warm path uses the stored header too.
    const warm = await manager.forTurn("asha", "claude");
    expect(warm?.endpoint.headers).toEqual({ cookie: "_port_auth=r" });
  });

  it("parses the agent's metrics defensively", () => {
    expect(parseMetrics(metricsOf())).toEqual(metricsOf());
    expect(parseMetrics({ memory: {}, busy: {} })).toBeNull();
    expect(parseMetrics("nope")).toBeNull();
  });
});

/** A family that uses Otie at 08:00 and 19:00 Singapore time. */
function eveningFamily(): HouseholdActivity {
  const turnsByHour = Array.from({ length: 24 }, () => 0);
  turnsByHour[19] = 6;
  turnsByHour[8] = 6;
  return { timeZone: "Asia/Singapore", turnsByHour, recentTurns: 0 };
}

/** A running box of that family, with the adaptive warm window on, at `clock`. */
async function warmBox(clock: number, over: { monthlyBudgetUsd?: number } = {}) {
  const t = setup({ warm: DEFAULT_WARM_POLICY, clock, ...over });
  t.store.household("home-a", "asha");
  t.store.plan("asha", "claude");
  await t.manager.forSignIn("asha");
  const box = [...t.store.boxes.values()][0]!;
  t.store.activityFor.set(box.id, eveningFamily());
  // The current record (a save replaces it), idle as of the test clock now.
  const idleFor = (ms: number) =>
    (t.store.boxes.get(box.id)!.lastUsedAt = new Date(t.store.now().getTime() - ms));
  return { ...t, box, idleFor, status: () => t.store.boxes.get(box.id)?.status };
}

describe("BoxManager adaptive warm window", () => {
  const MIN = 60_000;
  /** 19:30 in Singapore on 2026-10-18. */
  const evening = Date.UTC(2026, 9, 18, 11, 30);
  /** 13:30 in Singapore. */
  const afternoon = Date.UTC(2026, 9, 18, 5, 30);

  it("keeps a box awake longer in the hours the family uses it", async () => {
    const { manager, idleFor, status, store, box, events } = await warmBox(evening);
    idleFor(5 * MIN);
    expect((await manager.sweep()).stopped).toBe(0);
    idleFor(DEFAULT_WARM_POLICY.activeMs + MIN);
    expect((await manager.sweep()).stopped).toBe(1);
    expect(status()).toBe("stopped");
    // The run is closed in the start log, for metering awake hours.
    expect(store.stops).toEqual([box.id]);
    expect(events.find((e) => e.event === "box_stop")).toMatchObject({ reason: "active_hours" });
  });

  it("stops sooner in an hour the family rarely uses", async () => {
    const { manager, idleFor, status, events } = await warmBox(afternoon);
    idleFor(DEFAULT_WARM_POLICY.quietMs + MIN);
    expect((await manager.sweep()).stopped).toBe(1);
    expect(status()).toBe("stopped");
    expect(events.find((e) => e.event === "box_stop")).toMatchObject({ reason: "quiet" });
  });

  it("over the fleet's monthly budget, stops every box after the night window", async () => {
    const t = await warmBox(evening, { monthlyBudgetUsd: 20 });
    t.provider.pricing = { hourlyUsd: { small: 0.018, standard: 0.036 }, startsPerDay: 200 };
    t.store.fleet = { hoursByClass: { small: 1000, standard: 100 }, starts: 10 }; // $21.60
    t.idleFor(DEFAULT_WARM_POLICY.nightMs + 1_000);
    expect((await t.manager.sweep()).stopped).toBe(1);
    expect(t.events.find((e) => e.event === "box_stop")).toMatchObject({ reason: "over_budget" });
  });

  it("without a warm policy keeps the fixed 10-minute window", async () => {
    const t = setup({ clock: evening });
    t.store.household("home-a", "asha");
    t.store.plan("asha", "claude");
    await t.manager.forSignIn("asha");
    const box = [...t.store.boxes.values()][0]!;
    box.lastUsedAt = new Date(evening - 9 * MIN);
    expect((await t.manager.sweep()).stopped).toBe(0);
    box.lastUsedAt = new Date(evening - 11 * MIN);
    expect((await t.manager.sweep()).stopped).toBe(1);
  });

  it("re-reads the household after a new turn, so a conversation in a quiet hour keeps its box", async () => {
    const { manager, store, box, advance, status } = await warmBox(afternoon);
    let t = afternoon;
    box.lastUsedAt = new Date(t - 1.5 * MIN);
    expect((await manager.sweep()).stopped).toBe(0); // quiet window (2 min) not over; read cached
    t += 10_000;
    advance(10_000);
    box.lastUsedAt = new Date(t); // a second message: a conversation is going on
    store.activityFor.set(box.id, { ...eveningFamily(), recentTurns: 2 });
    t += 3 * MIN;
    advance(3 * MIN);
    expect((await manager.sweep()).stopped).toBe(0);
    expect(status()).toBe("running");
  });

  it("asks the provider for a size only when the class changes", async () => {
    const { manager, provider, store, idleFor } = await warmBox(evening);
    idleFor(30 * MIN);
    await manager.sweep();
    await manager.forTurn("asha", "claude");
    // Same class as the last start (small): a plain resume, which may take back a stopping box.
    expect(provider.sizes().at(-1)).toBeUndefined();
    expect(store.starts.at(-1)?.class).toBe("small");
    idleFor(30 * MIN);
    await manager.sweep();
    await manager.forTurn("asha", "claude", { work: "transcription" });
    expect(provider.sizes().at(-1)).toBe("standard");
  });
});

describe("box endpoints", () => {
  it("keeps route secrets in the query and the token in headers", () => {
    const e = { url: "https://x-4900.on.example.dev/", query: { _token: "r" } };
    expect(boxUrl(e, "/auth/status", { provider: "claude" })).toBe(
      "https://x-4900.on.example.dev/auth/status?_token=r&provider=claude",
    );
    expect(boxUrl({ url: "http://127.0.0.1:4910" }, "turn")).toBe("http://127.0.0.1:4910/turn");
    expect(boxHeaders({ token: "abc" })).toEqual({
      authorization: "Bearer abc",
      "x-rift-box-token": "abc",
    });
  });

  it("shared mode serves everyone from one box", async () => {
    const shared = new SharedBoxes({
      url: "http://127.0.0.1:4900",
      token: "t",
      workspaceRoot: "/w",
    });
    expect((await shared.forTurn("u1")).account).toBe("u1");
    expect((await shared.forSignIn()).boxId).toBeNull();
    expect(await shared.removeSignIns()).toBe(0); // one sign-in, the developer's own
  });
});

function withAgent(ok: (account: string) => boolean = () => true) {
  const provider = new FakeBoxProvider();
  const store = new MemoryBoxStore();
  const calls: Array<{ boxId: string | null; account: string }> = [];
  const manager = new BoxManager({
    provider,
    store,
    healthy: async () => true,
    newToken: () => "token".padEnd(32, "x"),
    sleep: async () => undefined,
    metrics: async () => null,
    log: () => undefined,
    removeAccount: async (endpoint, account) => {
      calls.push({ boxId: endpoint.boxId, account });
      return ok(account);
    },
  });
  return { provider, store, manager, calls };
}

describe("removing sign-ins of people who left a family (ADR-0021 as built)", () => {
  it("removes them from a running box at once, and records each", async () => {
    const { store, manager, calls } = withAgent();
    store.household("home-a", "asha");
    const id = (await manager.forSignIn("asha")).boxId ?? "";
    store.removals.set(id, ["ravi"]);
    expect(await manager.removeSignIns(id)).toBe(1);
    expect(calls).toEqual([{ boxId: id, account: "ravi" }]);
    expect(store.removalResults).toEqual([{ boxId: id, account: "ravi", ok: true }]);
    expect(await manager.removeSignIns(id)).toBe(0);
  });

  it("never starts a stopped box for it: the next start removes them before anything runs", async () => {
    const { provider, store, manager, calls } = withAgent();
    store.household("home-a", "asha");
    store.plan("asha", "claude");
    const id = (await manager.forSignIn("asha")).boxId ?? "";
    await store.save(id, { status: "stopped" });
    provider.state.set(store.boxes.get(id)?.externalId ?? "", "stopped");
    store.removals.set(id, ["ravi"]);
    expect(await manager.removeSignIns(id)).toBe(0);
    expect(provider.ops()).toEqual(["create"]);
    expect(calls).toEqual([]);

    await manager.forTurn("asha", "claude");
    expect(provider.ops()).toEqual(["create", "start"]);
    expect(calls).toEqual([{ boxId: id, account: "ravi" }]);
  });

  it("keeps a failed removal queued; the sweep retries before the idle stop", async () => {
    let agentUp = false;
    const { store, manager, calls } = withAgent(() => agentUp);
    store.household("home-a", "asha");
    const id = (await manager.forSignIn("asha")).boxId ?? "";
    store.removals.set(id, ["ravi"]);
    expect(await manager.removeSignIns(id)).toBe(0);
    expect(await store.removalsDue(id)).toEqual(["ravi"]);

    agentUp = true;
    for (const b of store.boxes.values()) b.lastUsedAt = new Date(Date.now() - 60 * 60_000);
    expect(await manager.sweep()).toEqual({ stopped: 1, woken: 0, failed: 0, destroyed: 0 });
    expect(calls.map((c) => c.account)).toEqual(["ravi", "ravi"]);
    expect(await store.removalsDue(id)).toEqual([]);
    expect(store.removalResults.map((r) => r.ok)).toEqual([false, true]);
  });
});

describe("boxRemoveAccount", () => {
  it("posts the account with the box's auth and route headers; false on failure", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const endpoint = {
      boxId: "b1",
      url: "https://box.example",
      token: "t".repeat(32),
      headers: { cookie: "_port_auth=r" },
      workspaceRoot: "/ws",
    };
    const answer = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    expect(await boxRemoveAccount(endpoint, "u1", 1_000, answer)).toBe(true);
    expect(seen[0]?.url).toBe("https://box.example/accounts/remove");
    expect(seen[0]?.init.body).toBe(JSON.stringify({ account: "u1" }));
    expect(seen[0]?.init.headers).toMatchObject({
      cookie: "_port_auth=r",
      authorization: `Bearer ${"t".repeat(32)}`,
    });
    const refused = (async () => new Response("{}", { status: 409 })) as typeof fetch;
    expect(await boxRemoveAccount(endpoint, "u1", 1_000, refused)).toBe(false);
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    expect(await boxRemoveAccount(endpoint, "u1", 1_000, down)).toBe(false);
  });
});

const boxOf = (store: MemoryBoxStore) => [...store.boxes.values()][0];

describe("a closed family's box (ADR-0021 as built)", () => {
  it("deletes a stopped box through the provider without starting it", async () => {
    const { provider, store, manager, events } = setup();
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    const id = boxOf(store)?.id ?? "";
    await manager.sweep(); // not idle yet: nothing happens
    await store.save(id, { status: "stopped" });
    provider.state.set(boxOf(store)?.externalId ?? "", "stopped");
    store.closeFamilyOf(id);

    expect(await manager.sweep()).toMatchObject({ destroyed: 1, woken: 0, failed: 0 });
    expect(provider.ops()).toEqual(["create", "destroy"]);
    expect(boxOf(store)).toMatchObject({
      status: "destroyed",
      endpoint: null,
      workspaceRoot: null,
    });
    expect(events).toContainEqual({ event: "box_destroyed", boxId: id, driver: "fake" });
    expect(await manager.sweep()).toMatchObject({ destroyed: 0 }); // once
  });

  it("waits while a turn runs in a running box, or while its agent can't say", async () => {
    const { provider, store, manager, events, setMetrics } = setup();
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    const id = boxOf(store)?.id ?? "";
    store.closeFamilyOf(id);

    setMetrics(metricsOf({ turns: 1 }));
    expect(await manager.sweep()).toMatchObject({ destroyed: 0 });
    setMetrics(null);
    expect(await manager.sweep()).toMatchObject({ destroyed: 0 });
    expect(provider.ops()).toEqual(["create"]);
    expect(
      events.filter((e) => e.event === "box_destroy_skipped").map((e) => "why" in e && e.why),
    ).toEqual(["busy", "no_metrics"]);

    setMetrics(metricsOf());
    expect(await manager.sweep()).toMatchObject({ destroyed: 1 });
    expect(provider.ops()).toEqual(["create", "destroy"]);
  });

  it("records and logs a failed delete with a short code, and retries it after the backoff", async () => {
    const { provider, store, manager, events, setMetrics } = setup();
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    const id = boxOf(store)?.id ?? "";
    setMetrics(metricsOf());
    store.closeFamilyOf(id);
    // As the Boat provider throws it: BoxUnavailable around the API error (whose message may hold
    // a URL, never stored or logged).
    const api = Object.assign(new Error("https://api.example.com/sandboxes/x?_token=secret"), {
      name: "BoatApiError",
      status: 503,
    });
    provider.failDestroy = new BoxUnavailable("capacity", api.message, { cause: api });

    expect(await manager.sweep()).toMatchObject({ destroyed: 0, failed: 1 });
    expect(store.destroyFailures.get(id)).toEqual({
      attempts: 1,
      error: "BoxUnavailable:capacity:503",
    });
    expect(events).toContainEqual({
      event: "box_destroy_failed",
      boxId: id,
      driver: "fake",
      attempts: 1,
      error: "BoxUnavailable:capacity:503",
    });
    expect(JSON.stringify(events)).not.toContain("secret");
    // Held back by the backoff, so the next sweep doesn't call the provider again.
    await manager.sweep();
    expect(provider.ops().filter((o) => o === "destroy")).toHaveLength(1);

    provider.failDestroy = undefined;
    store.destroyBackoff.clear();
    expect(await manager.sweep()).toMatchObject({ destroyed: 1 });
    expect(boxOf(store)?.status).toBe("destroyed");
  });

  it("never brings the box back, even for a caller that held it from before the close", async () => {
    const { provider, store, manager } = setup();
    store.household("home-a", "asha");
    await manager.forSignIn("asha");
    store.plan("asha", "claude");
    const id = boxOf(store)?.id ?? "";
    await store.save(id, { status: "stopped" });
    provider.state.set(boxOf(store)?.externalId ?? "", "stopped");
    store.closeFamilyOf(id);

    await expect(manager.forTurn("asha", "claude")).rejects.toMatchObject({ reason: "closed" });
    // A record read before the close: refused before any start, and the row can't be revived.
    const held = { ...(boxOf(store) as BoxRecord), destroyRequestedAt: null };
    await expect(manager["ready"](held)).rejects.toMatchObject({ reason: "closed" });
    await store.save(id, { status: "running" });
    expect(boxOf(store)?.status).toBe("stopped");
    expect(provider.ops()).toEqual(["create"]);
  });
});
