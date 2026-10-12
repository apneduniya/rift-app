import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem } from "./dal.js";
import { waAuth } from "./schema/index.js";
import { pgErrorOf } from "./test/fixtures.js";
import { waAuthClear, waAuthDelete, waAuthGet, waAuthSet } from "./wa-auth.js";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const entries = (o: Record<string, string>) => new Map(Object.entries(o));

describe("WhatsApp auth state store (ADR-0002 §2)", () => {
  it("upserts, reads, deletes and clears per shard", async () => {
    await withSystem(db, (tx) => waAuthSet(tx, 11, entries({ creds: "ct1", "keys/a/1": "ct2" })));
    await withSystem(db, (tx) => waAuthSet(tx, 12, entries({ creds: "other" })));
    await withSystem(db, (tx) => waAuthSet(tx, 11, entries({ creds: "ct3" })));

    const got = await withSystem(db, (tx) => waAuthGet(tx, 11, ["creds", "keys/a/1", "nope"]));
    expect(Object.fromEntries(got)).toEqual({ creds: "ct3", "keys/a/1": "ct2" });

    await withSystem(db, (tx) => waAuthDelete(tx, 11, ["keys/a/1"]));
    expect((await withSystem(db, (tx) => waAuthGet(tx, 11, ["keys/a/1"]))).size).toBe(0);

    expect(await withSystem(db, (tx) => waAuthClear(tx, 11))).toBe(1);
    expect((await withSystem(db, (tx) => waAuthGet(tx, 11, ["creds"]))).size).toBe(0);
    const kept = await withSystem(db, (tx) => waAuthGet(tx, 12, ["creds"]));
    expect(kept.get("creds")).toBe("other");
  });

  it("is not readable or writable by the app role directly", async () => {
    expect(await pgErrorOf(withSystem(db, (tx) => tx.select().from(waAuth)))).toMatch(
      /permission denied/,
    );
    expect(
      await pgErrorOf(
        withSystem(db, (tx) => tx.insert(waAuth).values({ shard: 1, key: "creds", valueCt: "x" })),
      ),
    ).toMatch(/permission denied/);
  });
});
