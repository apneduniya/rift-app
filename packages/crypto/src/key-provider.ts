/**
 * Wraps and unwraps per-record data keys (ADR-0007 envelope encryption). In production the key
 * encryption key never leaves KMS; `DevKeyProvider` exists for local development and tests.
 */
export interface KeyProvider {
  /** A fresh 256-bit data key, plus the same key wrapped by the key encryption key. */
  generateDataKey(context: EncryptionContext): Promise<DataKey>;
  /** The plaintext data key for a wrapped key; fails if the context differs from encryption. */
  unwrapDataKey(
    wrapped: Uint8Array,
    keyId: string,
    context: EncryptionContext,
  ): Promise<Uint8Array>;
}

export interface DataKey {
  keyId: string;
  plaintext: Uint8Array;
  wrapped: Uint8Array;
}

/**
 * Binds a ciphertext to where it lives (for example `{ table: "connected_accounts", id, user_id }`),
 * so a ciphertext copied into another row or account will not decrypt.
 */
export type EncryptionContext = Readonly<Record<string, string>>;

/** Stable serialisation, used as AES-GCM additional data. */
export function canonicalContext(context: EncryptionContext): Uint8Array {
  const sorted = Object.keys(context)
    .toSorted()
    .map((k) => [k, context[k]]);
  return new TextEncoder().encode(JSON.stringify(sorted));
}
