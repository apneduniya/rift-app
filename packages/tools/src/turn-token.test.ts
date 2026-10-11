import { describe, expect, it } from "vitest";
import { signTurnToken, verifyTurnToken } from "./turn-token.js";

const KEY = "test-only-turn-token-key-0123456789";
const claims = {
  userId: "01a12c9a-3c49-7125-be96-9a19350e659b",
  turnId: "01a12c9a-3c49-7125-be96-9a19350e659c",
  conversationId: "01a12c9a-3c49-7125-be96-9a19350e659d",
  scope: { kind: "private" as const },
  tainted: false,
  run: { kind: "interactive" as const },
};

describe("turn tokens (ADR-0016 §4)", () => {
  it("round-trips", async () => {
    expect(await verifyTurnToken(await signTurnToken(claims, KEY), KEY)).toEqual(claims);
  });

  it("expire after 10 minutes", async () => {
    const t = Date.now();
    const token = await signTurnToken(claims, KEY, t);
    await expect(verifyTurnToken(token, KEY, t + 11 * 60_000)).rejects.toThrow();
  });

  it("reject another key or a tampered payload", async () => {
    const token = await signTurnToken(claims, KEY);
    await expect(verifyTurnToken(token, `${KEY}x`)).rejects.toThrow();
    const [h, , s] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ c: { ...claims, userId: "01a12c9a-3c49-7125-be96-9a19350e6600" } }),
    ).toString("base64url");
    await expect(verifyTurnToken(`${h}.${forged}.${s}`, KEY)).rejects.toThrow();
  });
});
