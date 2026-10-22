import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt } from "./envelope.js";
import type { DataKey, EncryptionContext, KeyProvider } from "./key-provider.js";
import { DevKeyProvider } from "./providers.js";
import { isSessionEnvelope, SessionDataKey } from "./session-key.js";

/** Counts the calls that would be KMS requests in production. */
class CountingProvider implements KeyProvider {
  generated = 0;
  unwrapped = 0;
  constructor(private readonly inner: KeyProvider) {}
  generateDataKey(context: EncryptionContext): Promise<DataKey> {
    this.generated++;
    return this.inner.generateDataKey(context);
  }
  unwrapDataKey(wrapped: Uint8Array, keyId: string, context: EncryptionContext) {
    this.unwrapped++;
    return this.inner.unwrapDataKey(wrapped, keyId, context);
  }
}

const dev = () => new CountingProvider(new DevKeyProvider(new Uint8Array(randomBytes(32))));
const keyCtx = { table: "own_wa_auth", session: "s-1", use: "session_key" };
const rowCtx = (key: string, session = "s-1") => ({ table: "own_wa_auth", session, key });

describe("session data key (ADR-0030 §3)", () => {
  it("one GenerateDataKey seals a burst of records; nothing is unwrapped", async () => {
    const p = dev();
    const { key } = await SessionDataKey.create(p, keyCtx);
    const sealed = Array.from({ length: 500 }, (_, i) =>
      key.encrypt(`signal-${i}`, rowCtx(`k/${i}`)),
    );
    expect(sealed.every((s, i) => key.decrypt(s, rowCtx(`k/${i}`)) === `signal-${i}`)).toBe(true);
    expect(sealed[0]).not.toContain("signal-0");
    expect(p).toMatchObject({ generated: 1, unwrapped: 0 });
  });

  it("opens again from its wrapped form with one unwrap, bound to its context", async () => {
    const p = dev();
    const { key, wrapped } = await SessionDataKey.create(p, keyCtx);
    const record = key.encrypt("creds", rowCtx("creds"));
    const again = await SessionDataKey.open(p, wrapped, keyCtx);
    expect(again.decrypt(record, rowCtx("creds"))).toBe("creds");
    expect(p.unwrapped).toBe(1);
    await expect(SessionDataKey.open(p, wrapped, { ...keyCtx, session: "s-2" })).rejects.toThrow();
  });

  it("refuses a record moved to another key name, or to another session's key", async () => {
    const p = dev();
    const { key } = await SessionDataKey.create(p, keyCtx);
    const record = key.encrypt("secret", rowCtx("creds"));
    expect(() => key.decrypt(record, rowCtx("keys/a"))).toThrow();
    expect(() => key.decrypt(record, rowCtx("creds", "s-2"))).toThrow();
    const other = (await SessionDataKey.create(p, { ...keyCtx, session: "s-2" })).key;
    expect(() => other.decrypt(record, rowCtx("creds", "s-2"))).toThrow();
  });

  it("keeps the two envelope versions apart", async () => {
    const p = dev();
    const { key } = await SessionDataKey.create(p, keyCtx);
    const v2 = key.encrypt("x", rowCtx("creds"));
    const v1 = await encrypt(p, "x", rowCtx("creds"));
    expect(isSessionEnvelope(v2)).toBe(true);
    expect(isSessionEnvelope(v1)).toBe(false);
    expect(isSessionEnvelope("not json")).toBe(false);
    await expect(decrypt(p, v2, rowCtx("creds"))).rejects.toThrow();
    expect(() => key.decrypt(v1, rowCtx("creds"))).toThrow();
  });

  it("can't be used once destroyed", async () => {
    const { key } = await SessionDataKey.create(dev(), keyCtx);
    key.destroy();
    expect(() => key.encrypt("x", rowCtx("creds"))).toThrow(/destroyed/);
  });
});
