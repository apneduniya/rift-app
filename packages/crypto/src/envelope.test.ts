import { GenerateDataKeyCommand } from "@aws-sdk/client-kms";
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { decrypt, encrypt } from "./envelope.js";
import type { KeyProvider } from "./key-provider.js";
import { CachingKeyProvider, DevKeyProvider, KmsKeyProvider } from "./providers.js";

const dev = () => new DevKeyProvider(new Uint8Array(randomBytes(32)));
const ctx = { table: "connected_accounts", id: "acc-1", user_id: "user-1" };

describe("envelope encryption (ADR-0007)", () => {
  it("round-trips", async () => {
    const p = dev();
    const sealed = await encrypt(p, "refresh-token-value", ctx);
    expect(sealed).not.toContain("refresh-token-value");
    expect(await decrypt(p, sealed, ctx)).toBe("refresh-token-value");
  });

  it("uses a fresh data key and IV each time", async () => {
    const p = dev();
    expect(await encrypt(p, "same", ctx)).not.toBe(await encrypt(p, "same", ctx));
  });

  it("refuses a ciphertext moved to another row or user", async () => {
    const p = dev();
    const sealed = await encrypt(p, "secret", ctx);
    await expect(decrypt(p, sealed, { ...ctx, id: "acc-2" })).rejects.toThrow();
    await expect(decrypt(p, sealed, { ...ctx, user_id: "user-2" })).rejects.toThrow();
  });

  it("ignores context key order", async () => {
    const p = dev();
    const sealed = await encrypt(p, "secret", { a: "1", b: "2" });
    expect(await decrypt(p, sealed, { b: "2", a: "1" })).toBe("secret");
  });

  it("detects tampering", async () => {
    const p = dev();
    const env = JSON.parse(await encrypt(p, "secret", ctx)) as Record<string, string>;
    const c = Buffer.from(env["c"] ?? "", "base64");
    c[0] = (c[0] ?? 0) ^ 1;
    await expect(
      decrypt(p, JSON.stringify({ ...env, c: c.toString("base64") }), ctx),
    ).rejects.toThrow();
  });

  it("refuses other master keys and malformed envelopes", async () => {
    const sealed = await encrypt(dev(), "secret", ctx);
    await expect(decrypt(dev(), sealed, ctx)).rejects.toThrow();
    await expect(decrypt(dev(), '{"v":2}', ctx)).rejects.toThrow(/version 1/);
  });
});

function counting(inner: KeyProvider) {
  const unwrap = vi.spyOn(inner, "unwrapDataKey");
  return { inner, unwrap };
}

describe("CachingKeyProvider", () => {
  it("unwraps once within the TTL and hands out copies", async () => {
    const { inner, unwrap } = counting(dev());
    let t = 0;
    const p = new CachingKeyProvider(inner, 1000, 10, () => t);
    const sealed = await encrypt(p, "secret", ctx);
    expect(await decrypt(p, sealed, ctx)).toBe("secret");
    expect(await decrypt(p, sealed, ctx)).toBe("secret");
    expect(unwrap).toHaveBeenCalledTimes(1);
    t = 2000;
    expect(await decrypt(p, sealed, ctx)).toBe("secret");
    expect(unwrap).toHaveBeenCalledTimes(2);
  });

  it("keys the cache by context too", async () => {
    const p = new CachingKeyProvider(dev());
    const sealed = await encrypt(p, "secret", ctx);
    await decrypt(p, sealed, ctx);
    await expect(decrypt(p, sealed, { ...ctx, id: "acc-2" })).rejects.toThrow();
  });

  it("evicts the oldest entry when full", async () => {
    const { inner, unwrap } = counting(dev());
    const p = new CachingKeyProvider(inner, 60_000, 1);
    const a = await encrypt(p, "a", ctx);
    const b = await encrypt(p, "b", ctx);
    await decrypt(p, a, ctx);
    await decrypt(p, b, ctx);
    await decrypt(p, a, ctx);
    expect(unwrap).toHaveBeenCalledTimes(3);
  });
});

describe("KmsKeyProvider", () => {
  it("passes the encryption context to KMS", async () => {
    const plaintext = new Uint8Array(randomBytes(32));
    const send = vi.fn(async (command: unknown) =>
      command instanceof GenerateDataKeyCommand
        ? {
            KeyId: "arn:key",
            Plaintext: new Uint8Array(plaintext),
            CiphertextBlob: new Uint8Array([1, 2, 3]),
          }
        : { Plaintext: new Uint8Array(plaintext) },
    );
    const p = new KmsKeyProvider({ send } as never, "alias/rift-app");
    const sealed = await encrypt(p, "secret", ctx);
    expect(await decrypt(p, sealed, ctx)).toBe("secret");
    const [gen, dec] = send.mock.calls.map(
      (c) => (c[0] as { input: Record<string, unknown> }).input,
    );
    expect(gen?.["EncryptionContext"]).toEqual(ctx);
    expect(gen?.["KeySpec"]).toBe("AES_256");
    expect(dec?.["EncryptionContext"]).toEqual(ctx);
    expect(dec?.["KeyId"]).toBe("arn:key");
  });
});
