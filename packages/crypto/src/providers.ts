import { DecryptCommand, GenerateDataKeyCommand, type KMSClient } from "@aws-sdk/client-kms";
import { randomBytes } from "node:crypto";
import { open, seal } from "./aes.js";
import {
  canonicalContext,
  type DataKey,
  type EncryptionContext,
  type KeyProvider,
} from "./key-provider.js";

/**
 * AWS KMS: data keys are generated and unwrapped by KMS with the encryption context, so the key
 * encryption key never leaves KMS and CloudTrail records every unwrap (ADR-0007).
 */
export class KmsKeyProvider implements KeyProvider {
  constructor(
    private readonly kms: Pick<KMSClient, "send">,
    private readonly keyId: string,
  ) {}

  async generateDataKey(context: EncryptionContext): Promise<DataKey> {
    const out = await this.kms.send(
      new GenerateDataKeyCommand({
        KeyId: this.keyId,
        KeySpec: "AES_256",
        EncryptionContext: { ...context },
      }),
    );
    if (!out.Plaintext || !out.CiphertextBlob) throw new Error("KMS returned no data key");
    return {
      keyId: out.KeyId ?? this.keyId,
      plaintext: out.Plaintext,
      wrapped: out.CiphertextBlob,
    };
  }

  async unwrapDataKey(
    wrapped: Uint8Array,
    keyId: string,
    context: EncryptionContext,
  ): Promise<Uint8Array> {
    const out = await this.kms.send(
      new DecryptCommand({
        KeyId: keyId,
        CiphertextBlob: wrapped,
        EncryptionContext: { ...context },
      }),
    );
    if (!out.Plaintext) throw new Error("KMS returned no plaintext");
    return out.Plaintext;
  }
}

/**
 * Local development and tests only: wraps data keys with a 32-byte master key held in memory.
 * Never configure this in staging or production.
 */
export class DevKeyProvider implements KeyProvider {
  readonly keyId = "dev-local";

  constructor(private readonly masterKey: Uint8Array) {
    if (masterKey.length !== 32)
      throw new RangeError("DevKeyProvider: master key must be 32 bytes");
  }

  async generateDataKey(context: EncryptionContext): Promise<DataKey> {
    const plaintext = new Uint8Array(randomBytes(32));
    const sealed = seal(this.masterKey, plaintext, canonicalContext(context));
    const wrapped = Buffer.concat([sealed.iv, sealed.tag, sealed.ciphertext]);
    return { keyId: this.keyId, plaintext, wrapped: new Uint8Array(wrapped) };
  }

  async unwrapDataKey(
    wrapped: Uint8Array,
    keyId: string,
    context: EncryptionContext,
  ): Promise<Uint8Array> {
    if (keyId !== this.keyId) throw new Error(`DevKeyProvider: unknown key ${keyId}`);
    const iv = wrapped.subarray(0, 12);
    const tag = wrapped.subarray(12, 28);
    const ciphertext = wrapped.subarray(28);
    return new Uint8Array(open(this.masterKey, { iv, tag, ciphertext }, canonicalContext(context)));
  }
}

/**
 * Caches unwrapped data keys briefly so repeated reads of one token don't call KMS each time
 * (ADR-0007). Keys are cached per wrapped key and context; callers always get a copy.
 */
export class CachingKeyProvider implements KeyProvider {
  private readonly cache = new Map<string, { key: Uint8Array; expiresAt: number }>();

  constructor(
    private readonly inner: KeyProvider,
    private readonly ttlMs = 5 * 60_000,
    private readonly maxEntries = 1000,
    private readonly now: () => number = Date.now,
  ) {}

  generateDataKey(context: EncryptionContext): Promise<DataKey> {
    return this.inner.generateDataKey(context);
  }

  async unwrapDataKey(
    wrapped: Uint8Array,
    keyId: string,
    context: EncryptionContext,
  ): Promise<Uint8Array> {
    const id = `${keyId}:${Buffer.from(wrapped).toString("base64")}:${Buffer.from(canonicalContext(context)).toString("base64")}`;
    const hit = this.cache.get(id);
    if (hit && hit.expiresAt > this.now()) return new Uint8Array(hit.key);
    if (hit) this.evict(id);

    const key = await this.inner.unwrapDataKey(wrapped, keyId, context);
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.evict(oldest.value);
    }
    this.cache.set(id, { key: new Uint8Array(key), expiresAt: this.now() + this.ttlMs });
    return key;
  }

  /** Zeroes and drops every cached key (for shutdown or key rotation). */
  clear(): void {
    for (const id of this.cache.keys()) this.evict(id);
  }

  private evict(id: string): void {
    this.cache.get(id)?.key.fill(0);
    this.cache.delete(id);
  }
}
