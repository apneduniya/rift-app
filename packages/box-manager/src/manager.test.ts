import { describe, expect, it } from "vitest";
import { boxHeaders, boxUrl } from "./endpoint.js";
import { BoxManager } from "./manager.js";
import { BoxUnavailable } from "./provider.js";
import { SharedBoxes } from "./shared.js";
import { FakeBoxProvider, MemoryBoxStore } from "./testing.js";

function setup(over: { healthy?: () => Promise<boolean>; fallback?: boolean } = {}) {
  const provider = new FakeBoxProvider();
  const store = new MemoryBoxStore();
  let clock = Date.now();
  let token = 0;
  const manager = new BoxManager({
    provider,
    store,
    healthy: over.healthy ?? (async () => true),
    newToken: () => `token-${++token}`.padEnd(32, "x"),
    now: () => new Date(clock),
    sleep: async (ms) => void (clock += ms),
    ...(over.fallback
      ? { fallback: { boxId: null, url: "http://shared", token: "t", workspaceRoot: "/ws" } }
      : {}),
  });
  return { provider, store, manager, advance: (ms: number) => (clock += ms) };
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
    expect(await manager.sweep()).toEqual({ stopped: 1, woken: 0, failed: 0 });
    expect([...store.boxes.values()][0]?.status).toBe("stopped");

    const turn = await manager.forTurn("asha", "claude");
    expect(turn?.endpoint.url).toMatch(/^http:\/\/box-/);
    expect(provider.ops()).toEqual(["create", "stop", "start"]);
    expect([...store.boxes.values()][0]?.status).toBe("running");
    expect(provider.ops()).not.toContain("destroy");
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
  });
});
