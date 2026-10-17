import pg from "pg";

/**
 * First key of the two-key advisory lock that says "this process owns a WhatsApp number"
 * (ASCII "RIFT"); the second key is the shard. Fixed forever: every gateway, `wa:pair` and
 * `wa:unpair` must agree on it.
 */
export const WA_LEASE_KEY = 0x52_49_46_54;

/** How often the holder checks that its lock connection is alive and still holds the lock. */
const HEARTBEAT_MS = 10_000;

/**
 * Single owner per number (ADR-0002 §2). Held = this process may open the WhatsApp socket and
 * write the number's auth state. Lost = the lock connection died; stop at once.
 */
export interface Lease {
  readonly held: boolean;
  /** Takes the lease if nobody holds it. Never waits; call again later. */
  tryAcquire(): Promise<boolean>;
  release(): Promise<void>;
  /** Called once if a held lease is lost (connection dropped, backend terminated). */
  onLost(listener: () => void): void;
}

export interface PgShardLeaseOptions {
  connectionString: string;
  shard: number;
  heartbeatMs?: number;
  log?: (line: string) => void;
}

/**
 * The lease as a session-level `pg_try_advisory_lock(WA_LEASE_KEY, shard)` on a dedicated
 * connection (TCP keepalive on). Postgres releases it when the session ends, so a crashed holder
 * frees the number as soon as its backend goes away. A heartbeat checks `pg_locks` so a silently
 * dead connection is noticed within `heartbeatMs` plus the query timeout.
 */
export class PgShardLease implements Lease {
  private client: pg.Client | undefined;
  private isHeld = false;
  private releasing = false;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private readonly listeners: Array<() => void> = [];

  constructor(private readonly opts: PgShardLeaseOptions) {}

  get held(): boolean {
    return this.isHeld;
  }

  onLost(listener: () => void): void {
    this.listeners.push(listener);
  }

  async tryAcquire(): Promise<boolean> {
    if (this.isHeld) return true;
    const client = await this.connect();
    const r = await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1, $2) as ok", [
      WA_LEASE_KEY,
      this.opts.shard,
    ]);
    if (r.rows[0]?.ok !== true) return false;
    this.isHeld = true;
    this.heartbeat = setInterval(() => void this.check(), this.opts.heartbeatMs ?? HEARTBEAT_MS);
    return true;
  }

  /** The lock connection's backend pid (tests terminate it to simulate a lost holder). */
  async backendPid(): Promise<number> {
    const client = await this.connect();
    const r = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
    return Number(r.rows[0]?.pid);
  }

  async release(): Promise<void> {
    this.releasing = true;
    this.stopHeartbeat();
    const client = this.client;
    this.client = undefined;
    try {
      if (client && this.isHeld) {
        await client.query("select pg_advisory_unlock($1, $2)", [WA_LEASE_KEY, this.opts.shard]);
      }
    } finally {
      this.isHeld = false;
      await client?.end().catch(() => undefined);
      this.releasing = false;
    }
  }

  private async connect(): Promise<pg.Client> {
    if (this.client) return this.client;
    const client = new pg.Client({
      connectionString: this.opts.connectionString,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      query_timeout: 10_000,
      application_name: "rift-gateway-lease",
    });
    // Without an "error" listener a terminated idle connection would crash the process.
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

  /** Is the lock connection alive and does it still hold the lock? Anything else is a loss. */
  private async check(): Promise<void> {
    const client = this.client;
    if (!client || !this.isHeld) return;
    try {
      const r = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and granted
           and pid = pg_backend_pid() and classid = $1 and objid = $2 and objsubid = 2`,
        [WA_LEASE_KEY, this.opts.shard],
      );
      if (Number(r.rows[0]?.n) > 0) return;
      this.opts.log?.("whatsapp: lease check found the lock gone");
    } catch {
      this.opts.log?.("whatsapp: lease check failed");
    }
    this.dropped(client);
    await client.end().catch(() => undefined);
  }

  private dropped(client: pg.Client): void {
    if (client !== this.client) return;
    this.client = undefined;
    this.stopHeartbeat();
    if (!this.isHeld || this.releasing) return;
    this.isHeld = false;
    for (const listener of this.listeners) listener();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }
}
