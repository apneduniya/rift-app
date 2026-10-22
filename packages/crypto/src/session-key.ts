import { open, seal } from "./aes.js";
import { canonicalContext, type EncryptionContext, type KeyProvider } from "./key-provider.js";

/**
 * One data key for many records that share a lifetime (ADR-0030 §3: a personal WhatsApp
 * session's Signal keys). `create` costs one `GenerateDataKey` and `open` one unwrap; after that
 * every record is sealed and opened locally, so a busy session no longer calls KMS per key
 * write. The key is wrapped with its own context (bound to where the wrapped key is kept), and
 * each record still carries its own additional data, so a record copied to another session or
 * key does not open.
 *
 * Records are version 2 envelopes, `{v: 2, i, c, t}`: no wrapped key inside, unlike the per-record
 * envelope (`encrypt`/`decrypt`, version 1), which is unchanged and still refuses them.
 */
export class SessionDataKey {
  private destroyed = false;

  private constructor(private readonly key: Uint8Array) {}

  /** A new key, plus its wrapped form (`{k, w}` as JSON) to store beside the records. */
  static async create(
    provider: KeyProvider,
    context: EncryptionContext,
  ): Promise<{ key: SessionDataKey; wrapped: string }> {
    const dk = await provider.generateDataKey(context);
    const wrapped = JSON.stringify({ k: dk.keyId, w: b64(dk.wrapped) } satisfies WrappedKey);
    return { key: new SessionDataKey(dk.plaintext), wrapped };
  }

  /** Unwraps a stored key; fails if the context differs from `create`'s. */
  static async open(
    provider: KeyProvider,
    wrapped: string,
    context: EncryptionContext,
  ): Promise<SessionDataKey> {
    const parsed = parseWrapped(wrapped);
    return new SessionDataKey(await provider.unwrapDataKey(unb64(parsed.w), parsed.k, context));
  }

  encrypt(plaintext: string, context: EncryptionContext): string {
    const sealed = seal(
      this.live(),
      new TextEncoder().encode(plaintext),
      canonicalContext(context),
    );
    const envelope: EnvelopeV2 = {
      v: 2,
      i: b64(sealed.iv),
      c: b64(sealed.ciphertext),
      t: b64(sealed.tag),
    };
    return JSON.stringify(envelope);
  }

  /** Throws if the record was changed, or belongs to another key or context. */
  decrypt(envelope: string, context: EncryptionContext): string {
    const e = parseEnvelopeV2(envelope);
    const plain = open(
      this.live(),
      { iv: unb64(e.i), ciphertext: unb64(e.c), tag: unb64(e.t) },
      canonicalContext(context),
    );
    return new TextDecoder().decode(plain);
  }

  /** Zeroes the key; it can't be used after this. */
  destroy(): void {
    this.key.fill(0);
    this.destroyed = true;
  }

  private live(): Uint8Array {
    if (this.destroyed) throw new Error("SessionDataKey: destroyed");
    return this.key;
  }
}

/** True for a record sealed by a `SessionDataKey` (version 2); false for any other string. */
export function isSessionEnvelope(text: string): boolean {
  try {
    parseEnvelopeV2(text);
    return true;
  } catch {
    return false;
  }
}

interface WrappedKey {
  k: string; // key id
  w: string; // wrapped data key, base64
}

interface EnvelopeV2 {
  v: 2;
  i: string; // iv
  c: string; // ciphertext
  t: string; // tag
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

function parseWrapped(text: string): WrappedKey {
  const value: unknown = JSON.parse(text);
  if (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)["k"] === "string" &&
    typeof (value as Record<string, unknown>)["w"] === "string"
  ) {
    return value as WrappedKey;
  }
  throw new TypeError("SessionDataKey: not a wrapped key");
}

function parseEnvelopeV2(text: string): EnvelopeV2 {
  const value: unknown = JSON.parse(text);
  if (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>)["v"] === 2 &&
    ["i", "c", "t"].every((f) => typeof (value as Record<string, unknown>)[f] === "string")
  ) {
    return value as EnvelopeV2;
  }
  throw new TypeError("SessionDataKey: not a version 2 envelope");
}
