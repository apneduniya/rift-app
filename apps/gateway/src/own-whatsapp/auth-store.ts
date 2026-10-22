import type { KeyValueStore } from "@rift/channels";
import { decrypt, encrypt, type KeyProvider } from "@rift/crypto";
import {
  type Database,
  gwOwnWaAuthDelete,
  gwOwnWaAuthGet,
  gwOwnWaAuthSet,
  withSystem,
} from "@rift/db";

/**
 * The auth state of one personal session (ADR-0029 §3) in `app.own_wa_auth`. Every value is an
 * envelope bound to `{table, session, key}`, so a row copied to another session or key won't
 * decrypt. Plaintext exists only in this process. Once the session is unlinked the database
 * refuses writes; the store then stays quiet (`gone`) instead of failing Baileys' key writes.
 */
export class PgOwnAuthStore implements KeyValueStore {
  private refused = false;

  constructor(
    private readonly db: Database,
    private readonly sessionId: string,
    private readonly keys: KeyProvider,
  ) {}

  /** True once the database refused a write: the session was unlinked meanwhile. */
  get gone(): boolean {
    return this.refused;
  }

  private context(key: string) {
    return { table: "own_wa_auth", session: this.sessionId, key };
  }

  async get(key: string): Promise<string | null> {
    const rows = await withSystem(this.db, (tx) => gwOwnWaAuthGet(tx, this.sessionId, [key]));
    const ct = rows.get(key);
    return ct === undefined ? null : decrypt(this.keys, ct, this.context(key));
  }

  async set(entries: Readonly<Record<string, string>>): Promise<void> {
    if (this.refused) return;
    const sealed = new Map<string, string>();
    for (const [key, value] of Object.entries(entries)) {
      sealed.set(key, await encrypt(this.keys, value, this.context(key)));
    }
    const ok = await withSystem(this.db, (tx) => gwOwnWaAuthSet(tx, this.sessionId, sealed));
    if (!ok) this.refused = true;
  }

  async delete(keys: readonly string[]): Promise<void> {
    await withSystem(this.db, (tx) => gwOwnWaAuthDelete(tx, this.sessionId, keys));
  }
}
