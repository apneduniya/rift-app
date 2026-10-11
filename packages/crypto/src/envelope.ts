import { open, seal } from "./aes.js";
import { canonicalContext, type EncryptionContext, type KeyProvider } from "./key-provider.js";

const VERSION = 1;

interface EnvelopeV1 {
  v: 1;
  k: string; // key id
  w: string; // wrapped data key, base64
  i: string; // iv
  c: string; // ciphertext
  t: string; // tag
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

/**
 * Encrypts with a fresh data key per record; returns a self-describing string for a `text` or
 * `bytea` column. The plaintext data key is zeroed before returning.
 */
export async function encrypt(
  provider: KeyProvider,
  plaintext: string,
  context: EncryptionContext,
): Promise<string> {
  const key = await provider.generateDataKey(context);
  try {
    const sealed = seal(
      key.plaintext,
      new TextEncoder().encode(plaintext),
      canonicalContext(context),
    );
    const envelope: EnvelopeV1 = {
      v: VERSION,
      k: key.keyId,
      w: b64(key.wrapped),
      i: b64(sealed.iv),
      c: b64(sealed.ciphertext),
      t: b64(sealed.tag),
    };
    return JSON.stringify(envelope);
  } finally {
    key.plaintext.fill(0);
  }
}

/** Decrypts an envelope; throws if it was tampered with or the context doesn't match. */
export async function decrypt(
  provider: KeyProvider,
  envelope: string,
  context: EncryptionContext,
): Promise<string> {
  const parsed = parseEnvelope(envelope);
  const key = await provider.unwrapDataKey(unb64(parsed.w), parsed.k, context);
  try {
    const plain = open(
      key,
      { iv: unb64(parsed.i), ciphertext: unb64(parsed.c), tag: unb64(parsed.t) },
      canonicalContext(context),
    );
    return new TextDecoder().decode(plain);
  } finally {
    key.fill(0);
  }
}

function parseEnvelope(text: string): EnvelopeV1 {
  const value: unknown = JSON.parse(text);
  if (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    value.v === VERSION &&
    ["k", "w", "i", "c", "t"].every(
      (f) => typeof (value as Record<string, unknown>)[f] === "string",
    )
  ) {
    return value as EnvelopeV1;
  }
  throw new TypeError("decrypt: not a version 1 envelope");
}
