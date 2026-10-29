import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.js";

export type Database = NodePgDatabase<typeof schema>;

export interface PoolOptions {
  /** Most connections this pool opens (default 10). */
  max?: number;
  /**
   * PEM of the private CA that signed the server's certificate (ADR-0031: the portal on Vercel
   * reaching PgBouncer over the internet). Set, the pool requires TLS, checks the chain against
   * this CA alone and checks the host name or IP against the certificate: libpq's `verify-full`.
   * Any `ssl*` parameter in the URL is dropped, because node-postgres lets the URL's values
   * replace this setting. Unset: the URL decides (the services on the compose network).
   */
  ca?: string | undefined;
}

/** A node-postgres pool for `connectionString`; see {@link PoolOptions} for TLS. */
export function createPool(connectionString: string, options: PoolOptions = {}): pg.Pool {
  const { max = 10, ca } = options;
  if (!ca) return new pg.Pool({ connectionString, max });
  const url = new URL(connectionString);
  const ssl = Array.from(url.searchParams.keys()).filter((p) => p.startsWith("ssl"));
  for (const p of ssl) url.searchParams.delete(p);
  const pool = new pg.Pool({
    connectionString: url.toString(),
    max,
    ssl: { ca, rejectUnauthorized: true },
  });
  // A remote pooler may close an idle connection (or a frozen function wakes to a dead socket);
  // the pool drops that client and opens a new one on the next query, instead of the unhandled
  // 'error' ending the process. The pool listens only to idle clients: one in use gets its own
  // listener, so its query fails (and `withUser` can retry it) rather than the process exiting.
  pool.on("error", () => undefined);
  pool.on("connect", (client) => client.on("error", () => undefined));
  return pool;
}

/**
 * Connects as the application role (`rift_app`), which never bypasses row-level security.
 * Use the DAL (`withUser`, system functions) for every query.
 */
export function createDatabase(
  connectionString: string,
  max = 10,
  options: Omit<PoolOptions, "max"> = {},
): { db: Database; pool: pg.Pool } {
  const pool = createPool(connectionString, { ...options, max });
  return { db: drizzle(pool, { schema }), pool };
}
