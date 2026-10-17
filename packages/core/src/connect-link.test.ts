import { describe, expect, it } from "vitest";
import { signConnectLink, verifyConnectLink } from "./connect-link.js";

const KEY = "test-only-connect-link-key-0123456789";
const claims = { userId: "u1", app: "google-calendar", conversationId: "c1", exp: 1_000_000 };

describe("connect links", () => {
  it("round-trips and expires", () => {
    const t = signConnectLink(claims, KEY);
    expect(verifyConnectLink(t, KEY, 999_999)).toEqual(claims);
    expect(verifyConnectLink(t, KEY, 1_000_001)).toBeNull();
    expect(verifyConnectLink(t, KEY, 1_000_001, 60_000)).toEqual(claims);
  });

  it("rejects tampering and other keys", () => {
    const t = signConnectLink(claims, KEY);
    const [, sig] = t.split(".");
    const forged = `${Buffer.from(JSON.stringify({ ...claims, userId: "u2" })).toString("base64url")}.${sig}`;
    expect(verifyConnectLink(forged, KEY, 0)).toBeNull();
    expect(verifyConnectLink(t, `${KEY}-other`, 0)).toBeNull();
    expect(verifyConnectLink("garbage", KEY, 0)).toBeNull();
  });

  it("carries the add-another-account flag only when set", () => {
    const t = signConnectLink({ ...claims, another: true }, KEY);
    expect(verifyConnectLink(t, KEY, 0)).toEqual({ ...claims, another: true });
    expect(verifyConnectLink(signConnectLink(claims, KEY), KEY, 0)).not.toHaveProperty("another");
  });
});
