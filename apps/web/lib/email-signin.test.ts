import { createDatabase } from "@rift/db";
import { afterAll, describe, expect, inject, it } from "vitest";
import { startEmailSignIn, verifyEmailCode } from "./email-signin";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const KEY = "test-only-code-hash-key-0123456789abcdef";

describe("email sign-in codes", () => {
  it("accepts the right code once, and refuses a wrong or reused one", async () => {
    const email = `maya.${Math.random().toString(36).slice(2, 7)}@example.com`;
    const issued = await startEmailSignIn(db, email, KEY);
    expect(issued?.code).toMatch(/^\d{6}$/);
    const wrong = issued?.code === "000000" ? "111111" : "000000";
    expect(await verifyEmailCode(db, email, wrong, KEY)).toBe(false);
    expect(await verifyEmailCode(db, email, issued?.code ?? "", KEY)).toBe(true);
    expect(await verifyEmailCode(db, email, issued?.code ?? "", KEY)).toBe(false);
  });

  it("ignores spacing in the typed code but needs six digits", async () => {
    const email = `leo.${Math.random().toString(36).slice(2, 7)}@example.com`;
    const issued = await startEmailSignIn(db, email, KEY);
    const spaced = `${issued?.code.slice(0, 3)} ${issued?.code.slice(3)}`;
    expect(await verifyEmailCode(db, email, "123", KEY)).toBe(false);
    expect(await verifyEmailCode(db, email, spaced, KEY)).toBe(true);
  });
});
