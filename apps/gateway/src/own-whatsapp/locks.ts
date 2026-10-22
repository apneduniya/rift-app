import pg from "pg";

/**
 * First key of the advisory locks that say "this process runs that personal session" (ASCII
 * "OWNW"); the second key is the session's `lock_no`. Separate from the Otie number's
 * `WA_LEASE_KEY` (ADR-0002 §2) so the two never collide (ADR-0030 §3).
 */
export const OWN_WA_LEASE_KEY = 0x4f_57_4e_57;

const HEARTBEAT_MS = 10_000;

/** One owner per personal session. */
export interface SessionLocks {
  tryLock(lockNo: number): Promise<boolean>;
  unlock(lockNo: number): Promise<void>;
  /** Called once if the locks are lost (connection dropped): every session must stop. */
  onLost(listener: () => void): void;
  close(): Promise<void>;
}

/**
 * Every personal session's lock on one dedicated connection (keepalive on), so 40 sessions use one
 * Postgres connection, not 40. A heartbeat checks the connection; if it dies, Postgres has
 * released every lock, so all sessions stop and are picked up again on the next poll.
 */
export class PgSessionLocks implements SessionLocks {
  private client: pg.Client | undefined;
  private readonly held = new Set<number>();
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private readonly listeners: Array<() => void> = [];
  private closing = false;

  constructor(private readonly opts: { connectionString: string; log?: (line: string) => void }) {}

  onLost(listener: () => void): void {
    this.listeners.push(listener);
  }

  async tryLock(lockNo: number): Promise<boolean> {
    if (this.held.has(lockNo)) return true;
    const client = await this.connect();
    const r = await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1, $2) as ok", [
      OWN_WA_LEASE_KEY,
      lockNo,
    ]);
    if (r.rows[0]?.ok !== true) return false;
    this.held.add(lockNo);
    this.heartbeat ??= setInterval(() => void this.check(), HEARTBEAT_MS);
    return true;
  }

  async unlock(lockNo: number): Promise<void> {
    if (!this.held.delete(lockNo) || !this.client) return;
    await this.client
      .query("select pg_advisory_unlock($1, $2)", [OWN_WA_LEASE_KEY, lockNo])
      .catch(() => undefined);
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.held.clear();
    const client = this.client;
    this.client = undefined;
    await client?.end().catch(() => undefined);
  }

  private async connect(): Promise<pg.Client> {
    if (this.client) return this.client;
    const client = new pg.Client({
      connectionString: this.opts.connectionString,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      query_timeout: 10_000,
      application_name: "rift-gateway-own-wa-locks",
    });
    client.on("error", () => this.dropped(client));
    client.on("end", () => this.dropped(client));
    try {
      await client.connect();
    } catch (error: unknown) {
      await client.end().catch(() => undefined);
      throw error;
    }
    this.client = client;
    return client;
  }

  private async check(): Promise<void> {
    const client = this.client;
    if (!client || this.held.size === 0) return;
    try {
      await client.query("select 1");
    } catch {
      this.opts.log?.("own whatsapp: lock connection check failed");
      this.dropped(client);
      await client.end().catch(() => undefined);
    }
  }

  private dropped(client: pg.Client): void {
    if (client !== this.client) return;
    this.client = undefined;
    if (this.closing || this.held.size === 0) return;
    this.held.clear();
    for (const listener of this.listeners) listener();
  }
}

/** In-process locks for tests and a single gateway without Postgres session locks. */
export class MemorySessionLocks implements SessionLocks {
  readonly held = new Set<number>();
  tryLock(lockNo: number): Promise<boolean> {
    if (this.held.has(lockNo)) return Promise.resolve(false);
    this.held.add(lockNo);
    return Promise.resolve(true);
  }
  unlock(lockNo: number): Promise<void> {
    this.held.delete(lockNo);
    return Promise.resolve();
  }
  onLost(): void {}
  close(): Promise<void> {
    this.held.clear();
    return Promise.resolve();
  }
}
