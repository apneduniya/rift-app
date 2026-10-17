import { seed } from "@rift/db/testing";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { PgShardLease } from "./lease.js";

// Runs as `rift_app`, the gateway's own role; terminating a backend needs the admin role.
const appUrl = inject("appUrl");
const adminUrl = inject("adminUrl");
const open: PgShardLease[] = [];
const lease = (shard: number, heartbeatMs?: number) => {
  const l = new PgShardLease({
    connectionString: appUrl,
    shard,
    ...(heartbeatMs ? { heartbeatMs } : {}),
  });
  open.push(l);
  return l;
};
afterEach(async () => {
  await Promise.all(open.splice(0).map((l) => l.release()));
});

describe("PgShardLease (single owner per number, ADR-0002 §2)", () => {
  it("lets one holder per shard in, independent of other shards, and hands over on release", async () => {
    const a = lease(41);
    const b = lease(41);
    expect(await a.tryAcquire()).toBe(true);
    expect(await a.tryAcquire()).toBe(true); // already held: no second lock
    expect(await b.tryAcquire()).toBe(false);
    expect(await lease(42).tryAcquire()).toBe(true);
    await a.release();
    expect(a.held).toBe(false);
    expect(await b.tryAcquire()).toBe(true);
  });

  it("reports a terminated holder as lost, and a waiter takes over", async () => {
    const a = lease(43);
    const b = lease(43);
    const lost = vi.fn();
    a.onLost(lost);
    expect(await a.tryAcquire()).toBe(true);
    expect(await b.tryAcquire()).toBe(false);
    const pid = await a.backendPid();
    await seed(adminUrl, [["select pg_terminate_backend($1)", [pid]]]);
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    expect(a.held).toBe(false);
    await vi.waitFor(async () => expect(await b.tryAcquire()).toBe(true));
  });

  it("notices a lock that disappeared while the connection stayed up", async () => {
    const a = lease(44, 50);
    const lost = vi.fn();
    a.onLost(lost);
    expect(await a.tryAcquire()).toBe(true);
    const other = lease(44);
    expect(await other.tryAcquire()).toBe(false);
    // Nothing in Rift does this; it stands in for any way the lock could vanish under a live
    // session. The heartbeat (every 50 ms here) must see it gone.
    await a["client"]?.query("select pg_advisory_unlock_all()");
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    expect(await other.tryAcquire()).toBe(true);
  });

  it("keeps a held lease through heartbeats (the pg_locks check matches its own lock)", async () => {
    const a = lease(46, 50);
    const lost = vi.fn();
    a.onLost(lost);
    expect(await a.tryAcquire()).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(a.held).toBe(true);
    expect(lost).not.toHaveBeenCalled();
  });

  it("does not report a clean release as lost", async () => {
    const a = lease(45);
    const lost = vi.fn();
    a.onLost(lost);
    await a.tryAcquire();
    await a.release();
    await new Promise((r) => setTimeout(r, 50));
    expect(lost).not.toHaveBeenCalled();
  });
});
