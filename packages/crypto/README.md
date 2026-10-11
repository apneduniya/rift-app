# @rift/crypto

Envelope encryption for secrets stored in Postgres: Google refresh tokens, the WhatsApp session (ADR-0007).

- `encrypt(provider, plaintext, context)` makes a fresh 256-bit data key per record, encrypts with AES-256-GCM, and returns a self-describing string (version, key id, wrapped key, IV, ciphertext, tag). The plaintext key is zeroed afterwards.
- `context` (for example `{ table, id, user_id }`) is bound to the ciphertext as additional data and to KMS as the encryption context, so a ciphertext copied into another row or account won't decrypt.
- Providers:
  - `KmsKeyProvider`: production. The key encryption key never leaves KMS, and CloudTrail logs each unwrap.
  - `CachingKeyProvider`: keeps unwrapped keys up to 5 minutes. It hands out copies and zeroes keys on eviction.
  - `DevKeyProvider`: local development and tests only.

The vault service uses its own KMS key and its own provider instance (ADR-0017). Nothing else may decrypt with it.
