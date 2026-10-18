import {
  type BaileysAdapterOptions,
  type ChannelAdapter,
  createAuthState,
  OutboundPacer,
} from "@rift/channels";
import { DevKeyProvider } from "@rift/crypto";
import { createDatabase } from "@rift/db";
import { seed } from "@rift/db/testing";
import { afterAll, describe, expect, inject, it, vi } from "vitest";
import { PgAuthStore } from "./auth-store.js";
import { GatewayStats } from "../health.js";
import { HALT_KEY, readHalt } from "./halt.js";
import { PgShardLease } from "./lease.js";
import { LiveWhatsAppAdapter } from "./live-adapter.js";

const appUrl = inject("appUrl");
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(appUrl);
const leases: PgShardLease[] = [];
afterAll(async () => {
  await Promise.all(leases.map((l) => l.release()));
  await pool.end();
});

const keys = new DevKeyProvider(new Uint8Array(32).fill(7));
const newLease = (shard: number) => {
  const l = new PgShardLease({ connectionString: appUrl, shard });
  leases.push(l);
  return l;
};

const fake = () => {
  const adapter = {
    kind: "whatsapp" as const,
    start: vi.fn(() => Promise.resolve()),
    stop: vi.fn(() => Promise.resolve()),
    send: () => Promise.resolve({ messageId: "x" }),
    isConnected: () => true,
  };
  return adapter satisfies ChannelAdapter;
};

async function pair(shard: number): Promise<void> {
  const s = await createAuthState(new PgAuthStore(db, shard, keys));
  s.state.creds.account = { details: Buffer.from([1]) };
  await s.saveCreds();
}

function live(
  shard: number,
  makeAdapter: (o: BaileysAdapterOptions) => ChannelAdapter,
  extra: {
    store?: PgAuthStore;
    lease?: PgShardLease;
    onLeaseLost?: () => void;
    log?: string[];
  } = {},
) {
  return new LiveWhatsAppAdapter({
    shard,
    store: extra.store ?? new PgAuthStore(db, shard, keys),
    lease: extra.lease ?? newLease(shard),
    onLeaseLost: extra.onLeaseLost ?? (() => undefined),
    policy: { allowedSenders: new Set(["+99900000001"]), allowedGroups: new Set() },
    canMessage: () => Promise.resolve({ allowed: true }),
    pacer: new OutboundPacer({ perMinute: 1, burst: 1, jitterMs: [0, 0] }),
    log: (line) => extra.log?.push(line),
    pollMs: 20,
    makeAdapter,
  });
}

describe("LiveWhatsAppAdapter", () => {
  it("opens no socket and takes no lease until paired, then starts with the stored creds", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const lease = newLease(31);
    const adapter = live(31, makeAdapter, { lease });
    await adapter.start(() => Promise.resolve());
    await expect(
      adapter.send({ channel: "whatsapp", shard: 31, to: "+99900000001" }, { text: "hi" }, "k"),
    ).rejects.toThrow(/not connected/);
    expect(adapter.isConnected()).toBe(false);
    // Unpaired, the gateway leaves the lease free, so wa:pair can take it.
    expect(lease.held).toBe(false);
    expect(await newLease(31).tryAcquire()).toBe(true);
    await leases.at(-1)?.release();

    await pair(31);
    await vi.waitFor(() => expect(makeAdapter).toHaveBeenCalledTimes(1));
    const opts = makeAdapter.mock.calls[0]?.[0];
    expect(opts?.inboundPolicy?.allowedSenders?.has("+99900000001")).toBe(true);
    expect(opts?.authState.state.creds.account).toBeTruthy();
    expect(adapter.status()).toEqual({
      connected: true,
      paired: true,
      leaseHeld: true,
      halted: false,
    });
    await adapter.stop();
    expect(lease.held).toBe(false);
  });

  it("waits while wa:pair holds the lease, even once the creds look paired", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const pairing = newLease(34);
    expect(await pairing.tryAcquire()).toBe(true); // wa:pair running
    const log: string[] = [];
    const lease = newLease(34);
    const tries = vi.spyOn(lease, "tryAcquire");
    const adapter = live(34, makeAdapter, { log, lease });
    await adapter.start(() => Promise.resolve());
    await pair(34); // pair-success saved mid-way through linking
    // Wait for the polls themselves, not a fixed time: each one reads the store and asks for the
    // lease, which takes longer while other test files share the database. At least three refused.
    await vi.waitFor(
      async () => {
        expect(tries.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(await tries.mock.results[2]?.value).toBe(false);
      },
      { timeout: 10_000 },
    );
    expect(makeAdapter).not.toHaveBeenCalled();
    expect(log.filter((l) => l.includes("standing by"))).toHaveLength(1); // logged once

    await pairing.release(); // wa:pair finished
    await vi.waitFor(() => expect(makeAdapter).toHaveBeenCalledTimes(1));
    await adapter.stop();
  });

  it("gives the lease back if the creds were cleared while it waited for it", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const store = new PgAuthStore(db, 35, keys);
    await pair(35);
    const lease = newLease(35);
    // The first (unlocked) read sees a pairing; by the time the lease is taken it has gone.
    const acquire = lease.tryAcquire.bind(lease);
    vi.spyOn(lease, "tryAcquire").mockImplementationOnce(async () => {
      await store.clear();
      return acquire();
    });
    const adapter = live(35, makeAdapter, { store, lease });
    await adapter.start(() => Promise.resolve());
    expect(makeAdapter).not.toHaveBeenCalled();
    expect(lease.held).toBe(false);
    await adapter.stop();
  });

  it("a standby takes over when the holder's lock connection dies; the old one exits fenced", async () => {
    await pair(36);
    const first = fake();
    const lost = vi.fn();
    const store1 = new PgAuthStore(db, 36, keys);
    const lease1 = newLease(36);
    const a = live(36, () => first, { store: store1, lease: lease1, onLeaseLost: lost });
    await a.start(() => Promise.resolve());
    expect(first.start).toHaveBeenCalled();

    const second = vi.fn((_o: BaileysAdapterOptions) => fake());
    const b = live(36, second);
    await b.start(() => Promise.resolve());
    expect(b.isConnected()).toBe(false);
    expect(second).not.toHaveBeenCalled();

    await seed(adminUrl, [["select pg_terminate_backend($1)", [await lease1.backendPid()]]]);
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    expect(first.stop).toHaveBeenCalled();
    await expect(store1.set({ creds: "{}" })).rejects.toThrow(/lease lost/);
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    await b.stop();
  });

  it("halts on 440 so a restart does not reconnect, until wa:resume clears the marker", async () => {
    await pair(37);
    const first = fake();
    const log: string[] = [];
    const lease = newLease(37);
    let report: BaileysAdapterOptions["onConnectionState"];
    const gw = live(
      37,
      (o) => {
        report = o.onConnectionState;
        return first;
      },
      { lease, log },
    );
    await gw.start(() => Promise.resolve());
    expect(lease.held).toBe(true);
    report?.({ status: "replaced", code: 440 });
    await vi.waitFor(() => expect(lease.held).toBe(false));
    expect(first.stop).toHaveBeenCalled();
    expect(log.some((l) => l.startsWith("whatsapp: HALTED (440"))).toBe(true);
    expect(gw.status()).toMatchObject({ connected: false, halted: true, leaseHeld: false });
    expect(await readHalt(new PgAuthStore(db, 37, keys))).toMatchObject({
      status: "replaced",
      code: 440,
    });
    await gw.stop();

    // A restart stays halted: no socket.
    const restarted = vi.fn((_o: BaileysAdapterOptions) => fake());
    const b = live(37, restarted);
    await b.start(() => Promise.resolve());
    await new Promise((r) => setTimeout(r, 100));
    expect(restarted).not.toHaveBeenCalled();

    // wa:resume deletes only the marker; the waiting gateway connects by itself.
    await new PgAuthStore(db, 37, keys).delete([HALT_KEY]);
    await vi.waitFor(() => expect(restarted).toHaveBeenCalledTimes(1));
    expect(b.status().halted).toBe(false);
    await b.stop();
  });

  it("counts reconnects and Baileys problems for /health", async () => {
    await pair(38);
    const stats = new GatewayStats();
    let opts: BaileysAdapterOptions | undefined;
    const gw = new LiveWhatsAppAdapter({
      shard: 38,
      store: new PgAuthStore(db, 38, keys),
      lease: newLease(38),
      onLeaseLost: () => undefined,
      policy: { allowedSenders: null, allowedGroups: new Set() },
      canMessage: () => Promise.resolve({ allowed: true }),
      pacer: new OutboundPacer({ perMinute: 1, burst: 1, jitterMs: [0, 0] }),
      log: () => undefined,
      stats,
      makeAdapter: (o) => {
        opts = o;
        return fake();
      },
    });
    await gw.start(() => Promise.resolve());
    opts?.onConnectionState?.({ status: "reconnecting", delayMs: 1_000, code: 428 });
    opts?.logger?.error({ err: new Error("Bad MAC") }, "failed to decrypt message");
    opts?.logger?.error({}, "transaction failed, rolling back");
    expect(stats).toMatchObject({ reconnects: 1, decryptFailures: 1, transactionFailures: 1 });
    await gw.stop();
  });

  it("keeps polling after a failed check", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const store = new PgAuthStore(db, 33, keys);
    const log: string[] = [];
    const adapter = live(33, makeAdapter, { store, log });
    await adapter.start(() => Promise.resolve());
    vi.spyOn(store, "get").mockRejectedValueOnce(new Error("database hiccup"));
    // The failed check itself, however long the poll takes to get there.
    await vi.waitFor(() => expect(log.some((l) => l.includes("database hiccup"))).toBe(true), {
      timeout: 10_000,
    });
    await pair(33);
    await vi.waitFor(() => expect(makeAdapter).toHaveBeenCalledTimes(1));
    await adapter.stop();
  });

  it("stops polling when stopped while unpaired", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const adapter = live(32, makeAdapter);
    await adapter.start(() => Promise.resolve());
    await adapter.stop();
    await pair(32);
    await new Promise((r) => setTimeout(r, 100));
    expect(makeAdapter).not.toHaveBeenCalled();
  });
});
