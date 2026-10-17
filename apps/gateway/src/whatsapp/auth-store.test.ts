import { createAuthState } from "@rift/channels";
import { DevKeyProvider } from "@rift/crypto";
import { createDatabase } from "@rift/db";
import { seed } from "@rift/db/testing";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { PgAuthStore } from "./auth-store.js";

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

  it("refuses every write once fenced (lease lost), but still reads", async () => {
    const store = new PgAuthStore(db, 25, keys);
    await store.set({ a: "1" });
    store.fence();
    await expect(store.set({ a: "2" })).rejects.toThrow(/lease lost/);
    await expect(store.delete(["a"])).rejects.toThrow(/lease lost/);
    await expect(store.clear()).rejects.toThrow(/lease lost/);
    expect(await store.get("a")).toBe("1");
  });
});
