import type { KeyValueStore } from "@rift/channels";
import { decrypt, isSessionEnvelope, type KeyProvider, SessionDataKey } from "@rift/crypto";
import {
  type Database,
  gwOwnWaAuthDelete,
  gwOwnWaAuthGet,
  gwOwnWaAuthKeyGet,
  gwOwnWaAuthKeySet,
  gwOwnWaAuthSet,
  withSystem,
} from "@rift/db";

/** What the session's data key is wrapped with (KMS encryption context). */
const keyContext = (sessionId: string) => ({
  table: "own_wa_auth",
  session: sessionId,
  use: "session_key",
});

/**
 * The session's one data key (ADR-0030 §3): unwrapped from `own_wa_links.auth_key` (one KMS
 * Decrypt), or, at the session's first start, made (one GenerateDataKey) and stored. Null when
 * the session is no longer pairing or linked. The caller destroys it when the session stops.
 */
export async function sessionAuthKey(
  db: Database,
  sessionId: string,
  keys: KeyProvider,
): Promise<SessionDataKey | null> {
  const stored = await withSystem(db, (tx) => gwOwnWaAuthKeyGet(tx, sessionId));
  if (stored) return SessionDataKey.open(keys, stored, keyContext(sessionId));
  const made = await SessionDataKey.create(keys, keyContext(sessionId));
  const kept = await withSystem(db, (tx) => gwOwnWaAuthKeySet(tx, sessionId, made.wrapped));
  if (kept === made.wrapped) return made.key;
  made.key.destroy();
  // Another start stored its key first (or the session ended meanwhile).
  return kept ? SessionDataKey.open(keys, kept, keyContext(sessionId)) : null;
}

/**
 * The auth state of one personal session (ADR-0030 §3) in `app.own_wa_auth`. Every value is
 * sealed locally with the session's data key, bound to `{table, session, key}`, so a row copied
 * to another session or key won't decrypt, and a key write never calls KMS. Rows written before
 * session keys (per-record envelopes) still read, through the key provider; writes are always
 * the new format. Plaintext exists only in this process. Once the session is unlinked the
 * database refuses writes; the store then stays quiet (`gone`) instead of failing Baileys' writes.
 */
export class PgOwnAuthStore implements KeyValueStore {
  private refused = false;

  constructor(
    private readonly db: Database,
    private readonly sessionId: string,
    private readonly keys: KeyProvider,
    private readonly authKey: SessionDataKey,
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
    if (ct === undefined) return null;
    return isSessionEnvelope(ct)
      ? this.authKey.decrypt(ct, this.context(key))
      : decrypt(this.keys, ct, this.context(key));
  }

  async set(entries: Readonly<Record<string, string>>): Promise<void> {
    if (this.refused) return;
    const sealed = new Map<string, string>();
    for (const [key, value] of Object.entries(entries)) {
      sealed.set(key, this.authKey.encrypt(value, this.context(key)));
    }
    const ok = await withSystem(this.db, (tx) => gwOwnWaAuthSet(tx, this.sessionId, sealed));
    if (!ok) this.refused = true;
  }

  async delete(keys: readonly string[]): Promise<void> {
    await withSystem(this.db, (tx) => gwOwnWaAuthDelete(tx, this.sessionId, keys));
  }
}
