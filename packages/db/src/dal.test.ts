import { uuidv7 } from "@rift/core";
import { describe, expect, it } from "vitest";
import type { Database } from "./client.js";
import { connectionLost, withSystem, withUser } from "./dal.js";

const terminated = () => new Error("Connection terminated unexpectedly");

/**
 * A stand-in for drizzle's `transaction`: each call is one attempt. `fail(n)` decides how the
 * attempt fails: "begin" (the dead connection fails BEGIN, before the callback), "first" (the
 * callback's first statement fails) or nothing.
 */
function fakeDb(fail: (attempt: number) => "begin" | "first" | null) {
  let attempts = 0;
  const db = {
    async transaction(fn: (tx: unknown) => Promise<unknown>) {
      attempts += 1;
      const how = fail(attempts);
      if (how === "begin") throw terminated();
      let statements = 0;
      const tx = {
        async execute() {
          statements += 1;
          if (how === "first" && statements === 1) throw terminated();
          return { rows: [] };
        },
      };
      return fn(tx);
    },
  };
  return { db: db as unknown as Database, attempts: () => attempts };
}

describe("connectionLost", () => {
  it("knows a dead pooled connection, through causes", () => {
    expect(connectionLost(terminated())).toBe(true);
    expect(connectionLost(new Error("query failed", { cause: terminated() }))).toBe(true);
    expect(connectionLost(Object.assign(new Error("read"), { code: "ECONNRESET" }))).toBe(true);
    expect(connectionLost(new Error("duplicate key value"))).toBe(false);
    expect(connectionLost("Connection terminated")).toBe(false);
  });
});

describe("a connection found dead before the work starts", () => {
  const user = uuidv7();

  it("withUser runs again on a fresh connection when BEGIN or set_config fails", async () => {
    for (const how of ["begin", "first"] as const) {
      const f = fakeDb((n) => (n === 1 ? how : null));
      let ran = 0;
      await expect(withUser(f.db, user, async () => ++ran)).resolves.toBe(1);
      expect(f.attempts()).toBe(2);
    }
  });

  it("withSystem runs again when BEGIN fails", async () => {
    const f = fakeDb((n) => (n === 1 ? "begin" : null));
    await expect(withSystem(f.db, async () => "done")).resolves.toBe("done");
    expect(f.attempts()).toBe(2);
  });

  it("is not retried once the caller's work has begun", async () => {
    const f = fakeDb(() => null);
    let ran = 0;
    await expect(
      withUser(f.db, user, async () => {
        ran += 1;
        throw terminated();
      }),
    ).rejects.toThrow(/Connection terminated/);
    expect(ran).toBe(1);
    expect(f.attempts()).toBe(1);
  });

  it("retries once only, and never other errors", async () => {
    const dead = fakeDb(() => "begin");
    await expect(withSystem(dead.db, async () => 1)).rejects.toThrow(/Connection terminated/);
    expect(dead.attempts()).toBe(2);

    let attempts = 0;
    const broken = {
      transaction: async () => {
        attempts += 1;
        throw new Error("permission denied");
      },
    } as unknown as Database;
    await expect(withSystem(broken, async () => 1)).rejects.toThrow(/permission denied/);
    expect(attempts).toBe(1);
  });
});
