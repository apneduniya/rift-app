import { describe, expect, it } from "vitest";
import { createAuthState, InMemoryKeyValueStore } from "./auth-store.js";

describe("createAuthState (KeyValueStore-backed Baileys auth)", () => {
  it("creates fresh creds, then reloads them with Buffers intact", async () => {
    const store = new InMemoryKeyValueStore();
    const first = await createAuthState(store);
    expect(first.state.creds.registered).toBe(false);
    first.state.creds.registered = true; // Baileys mutates creds in place
    await first.saveCreds();

    const again = await createAuthState(store);
    expect(again.state.creds.registered).toBe(true);
    const key = again.state.creds.noiseKey.public;
    expect(Buffer.isBuffer(key)).toBe(true);
    expect(Buffer.from(key).equals(Buffer.from(first.state.creds.noiseKey.public))).toBe(true);
  });

  it("round-trips signal keys, including v7 lid-mapping, and deletes on null", async () => {
    const store = new InMemoryKeyValueStore();
    const { state } = await createAuthState(store);
    const session = Buffer.from([1, 2, 3, 250]);
    await state.keys.set({
      session: { "900000000000002.0": session },
      "lid-mapping": { "6581234567": "900000000000002" },
      "pre-key": { "1": { public: Buffer.from([9]), private: Buffer.from([8]) } },
    });

    const reloaded = (await createAuthState(store)).state.keys;
    const sessions = await reloaded.get("session", ["900000000000002.0", "missing"]);
    expect(Buffer.from(sessions["900000000000002.0"] ?? []).equals(session)).toBe(true);
    expect(sessions["missing"]).toBeUndefined();
    expect(await reloaded.get("lid-mapping", ["6581234567"])).toEqual({
      "6581234567": "900000000000002",
    });
    const preKey = (await reloaded.get("pre-key", ["1"]))["1"];
    expect(Buffer.isBuffer(preKey?.private)).toBe(true);

    await reloaded.set({ session: { "900000000000002.0": null } });
    expect(await reloaded.get("session", ["900000000000002.0"])).toEqual({});
  });

  it("keeps similarly named key types apart", async () => {
    const store = new InMemoryKeyValueStore();
    const { state } = await createAuthState(store);
    await state.keys.set({
      "sender-key": { a: Buffer.from([1]) },
      "sender-key-memory": { a: { "120363000000000001@g.us": true } },
    });
    expect([...store.data.keys()].toSorted()).toEqual([
      "keys/sender-key-memory/a",
      "keys/sender-key/a",
    ]);
  });

  it("rehydrates app-state sync keys as proto objects", async () => {
    const store = new InMemoryKeyValueStore();
    const { state } = await createAuthState(store);
    await state.keys.set({ "app-state-sync-key": { k1: { keyData: Buffer.from([7, 7]) } } });
    const got = (await createAuthState(store)).state.keys;
    const value = (await got.get("app-state-sync-key", ["k1"]))["k1"];
    expect(Buffer.from(value?.keyData ?? []).equals(Buffer.from([7, 7]))).toBe(true);
  });
});
