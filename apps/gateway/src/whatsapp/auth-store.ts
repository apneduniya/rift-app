import { KMSClient } from "@aws-sdk/client-kms";
import type { KeyValueStore } from "@rift/channels";
import {
  CachingKeyProvider,
  decrypt,
  DevKeyProvider,
  encrypt,
  type KeyProvider,
  KmsKeyProvider,
} from "@rift/crypto";
import {
  type Database,
  waAuthClear,
  waAuthDelete,
  waAuthGet,
  waAuthSet,
  withSystem,
} from "@rift/db";
import { WhatsAppConfigError } from "./config.js";

/**
 * Baileys auth state in Postgres (`app.wa_auth`), every value envelope-encrypted (ADR-0007) and
 * bound to its shard and key, so a row copied to another key or number will not decrypt.
 * Plaintext creds and Signal keys exist only in this process.
 */
export class PgAuthStore implements KeyValueStore {
  private fenced = false;

  constructor(
    private readonly db: Database,
    private readonly shard: number,
    private readonly keys: KeyProvider,
  ) {}

  private context(key: string) {
    return { table: "wa_auth", shard: String(this.shard), key };
  }

  async get(key: string): Promise<string | null> {
    const rows = await withSystem(this.db, (tx) => waAuthGet(tx, this.shard, [key]));
    const ct = rows.get(key);
    return ct === undefined ? null : decrypt(this.keys, ct, this.context(key));
  }

  /**
   * Refuses every later write. Called when the single-owner lease is lost: writes go through the
   * pool, not the lock connection, so without this a deposed gateway could still overwrite the
   * new owner's creds and keys in the moments before it exits.
   */
  fence(): void {
    this.fenced = true;
  }

  private writable(): void {
    if (this.fenced) throw new WhatsAppConfigError("WhatsApp lease lost; auth state is read-only");
  }

  async set(entries: Readonly<Record<string, string>>): Promise<void> {
    this.writable();
    const sealed = new Map<string, string>();
    for (const [key, value] of Object.entries(entries)) {
      sealed.set(key, await encrypt(this.keys, value, this.context(key)));
    }
    this.writable();
    await withSystem(this.db, (tx) => waAuthSet(tx, this.shard, sealed));
  }

  async delete(keys: readonly string[]): Promise<void> {
    this.writable();
    await withSystem(this.db, (tx) => waAuthDelete(tx, this.shard, keys));
  }

  /** Forgets this number's pairing entirely. */
  async clear(): Promise<number> {
    this.writable();
    return withSystem(this.db, (tx) => waAuthClear(tx, this.shard));
  }
}

/**
 * Key provider for the auth store: KMS when `WA_AUTH_KMS_KEY_ID` is set (staging, production);
 * otherwise a local 32-byte hex key in `WA_AUTH_DEV_KEY`, refused when NODE_ENV=production.
 */
export function authKeyProviderFromEnv(env: Readonly<Record<string, string | undefined>>) {
  const kmsKeyId = env["WA_AUTH_KMS_KEY_ID"];
  if (kmsKeyId) return new CachingKeyProvider(new KmsKeyProvider(new KMSClient({}), kmsKeyId));
  if (env["NODE_ENV"] === "production") {
    throw new WhatsAppConfigError("WA_AUTH_KMS_KEY_ID is required in production");
  }
  const devKey = env["WA_AUTH_DEV_KEY"] ?? "";
  if (!/^[0-9a-f]{64}$/i.test(devKey)) {
    throw new WhatsAppConfigError(
      "WA_AUTH_DEV_KEY must be 64 hex characters (openssl rand -hex 32), or set WA_AUTH_KMS_KEY_ID",
    );
  }
  return new DevKeyProvider(new Uint8Array(Buffer.from(devKey, "hex")));
}
