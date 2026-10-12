import {
  type BaileysAdapterOptions,
  type ChannelAdapter,
  createAuthState,
  OutboundPacer,
} from "@rift/channels";
import { DevKeyProvider } from "@rift/crypto";
import { createDatabase } from "@rift/db";
import { seed } from "@rift/db/testing";
import pg from "pg";
import { afterAll, describe, expect, inject, it, vi } from "vitest";
import { PgAuthStore } from "./auth-store.js";
import { LiveWhatsAppAdapter, PAIRING_LOCK_KEY } from "./live-adapter.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const keys = new DevKeyProvider(new Uint8Array(32).fill(7));

async function rawRows(shard: number): Promise<Array<{ key: string; value_ct: string }>> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const r = await client.query<{ key: string; value_ct: string }>(
      "select key, value_ct from app.wa_auth where shard = $1 order by key",
      [shard],
    );
    return r.rows;
  } finally {
    await client.end();
  }
}

describe("PgAuthStore (encrypted Baileys auth state in Postgres)", () => {
  it("persists creds and signal keys across reloads, encrypted at rest", async () => {
    const store = new PgAuthStore(db, 21, keys);
    const first = await createAuthState(store);
    first.state.creds.registered = true;
    await first.saveCreds();
    const session = Buffer.from([1, 2, 3, 250]);
    await first.state.keys.set({ session: { "900000000000002.0": session } });

    const again = await createAuthState(new PgAuthStore(db, 21, keys));
    expect(again.state.creds.registered).toBe(true);
    const noise = Buffer.from(first.state.creds.noiseKey.private);
    expect(Buffer.from(again.state.creds.noiseKey.private).equals(noise)).toBe(true);
    const got = await again.state.keys.get("session", ["900000000000002.0"]);
    expect(Buffer.from(got["900000000000002.0"] ?? []).equals(session)).toBe(true);

    const rows = await rawRows(21);
    expect(rows.map((r) => r.key)).toEqual(["creds", "keys/session/900000000000002.0"]);
    for (const row of rows) {
      expect(row.value_ct).not.toContain("noiseKey");
      expect(row.value_ct).not.toContain("registered");
      expect(JSON.parse(row.value_ct)).toMatchObject({ v: 1, k: "dev-local" });
    }
  });

  it("will not decrypt a value moved to another key or number", async () => {
    const store = new PgAuthStore(db, 22, keys);
    await store.set({ a: "secret-a" });
    const [row] = await rawRows(22);
    await seed(adminUrl, [
      ["insert into app.wa_auth (shard, key, value_ct) values (22, 'b', $1)", [row?.value_ct]],
      ["insert into app.wa_auth (shard, key, value_ct) values (23, 'a', $1)", [row?.value_ct]],
    ]);
    expect(await store.get("a")).toBe("secret-a");
    await expect(store.get("b")).rejects.toThrow();
    await expect(new PgAuthStore(db, 23, keys).get("a")).rejects.toThrow();
  });

  it("deletes and clears", async () => {
    const store = new PgAuthStore(db, 24, keys);
    await store.set({ a: "1", b: "2" });
    await store.delete(["a"]);
    expect(await store.get("a")).toBeNull();
    expect(await store.clear()).toBe(1);
    expect(await store.get("b")).toBeNull();
  });
});

const fake = (): ChannelAdapter => ({
  kind: "whatsapp",
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  send: () => Promise.resolve({ messageId: "x" }),
});

const live = (
  shard: number,
  makeAdapter: (o: BaileysAdapterOptions) => ChannelAdapter,
  store = new PgAuthStore(db, shard, keys),
) =>
  new LiveWhatsAppAdapter({
    shard,
    store,
    policy: { allowedSenders: new Set(["+99900000001"]), allowedGroups: new Set() },
    canMessage: () => Promise.resolve({ allowed: true }),
    pacer: new OutboundPacer({ perMinute: 1, burst: 1, jitterMs: [0, 0] }),
    log: () => undefined,
    pollMs: 20,
    makeAdapter,
  });

describe("LiveWhatsAppAdapter", () => {
  it("opens no socket until pairing has finished, then starts with the stored creds", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const adapter = live(31, makeAdapter);
    await adapter.start(() => Promise.resolve());
    await expect(
      adapter.send({ channel: "whatsapp", shard: 31, to: "+99900000001" }, { text: "hi" }, "k"),
    ).rejects.toThrow(/not paired/);

    // Half-way through pairing (wa:pair holds the lock): still nothing.
    const store = new PgAuthStore(db, 31, keys);
    await store.set({ [PAIRING_LOCK_KEY]: String(Date.now()) });
    const pairing = await createAuthState(store);
    pairing.state.creds.account = { details: Buffer.from([1]) };
    await pairing.saveCreds();
    await new Promise((r) => setTimeout(r, 100));
    expect(makeAdapter).not.toHaveBeenCalled();

    await store.delete([PAIRING_LOCK_KEY]);
    await vi.waitFor(() => expect(makeAdapter).toHaveBeenCalledTimes(1));
    const opts = makeAdapter.mock.calls[0]?.[0];
    expect(opts?.inboundPolicy?.allowedSenders?.has("+99900000001")).toBe(true);
    expect(opts?.authState.state.creds.account).toBeTruthy();
    await adapter.stop();
  });

  it("keeps polling after a failed check", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const store = new PgAuthStore(db, 33, keys);
    const adapter = live(33, makeAdapter, store);
    await adapter.start(() => Promise.resolve());
    vi.spyOn(store, "get").mockRejectedValueOnce(new Error("database hiccup"));
    await new Promise((r) => setTimeout(r, 60));
    const s = await createAuthState(new PgAuthStore(db, 33, keys));
    s.state.creds.account = { details: Buffer.from([1]) };
    await s.saveCreds();
    await vi.waitFor(() => expect(makeAdapter).toHaveBeenCalledTimes(1));
    await adapter.stop();
  });

  it("stops polling when stopped while unpaired", async () => {
    const makeAdapter = vi.fn((_o: BaileysAdapterOptions) => fake());
    const adapter = live(32, makeAdapter);
    await adapter.start(() => Promise.resolve());
    await adapter.stop();
    const store = new PgAuthStore(db, 32, keys);
    const s = await createAuthState(store);
    s.state.creds.account = { details: Buffer.from([1]) };
    await s.saveCreds();
    await new Promise((r) => setTimeout(r, 100));
    expect(makeAdapter).not.toHaveBeenCalled();
  });
});
