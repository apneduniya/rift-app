import "server-only";
import { createDatabase, type Database } from "@rift/db";
import { config } from "./config";

/**
 * One pool per server process; kept on globalThis so dev hot reloads don't leak connections.
 * On Vercel each function instance has its own pool, through PgBouncer (ADR-0031), which bounds
 * what all instances together may open on Postgres.
 */
const g = globalThis as typeof globalThis & { riftDb?: Database };

export function db(): Database {
  const c = config();
  g.riftDb ??= createDatabase(c.databaseUrl, 5, { ca: c.databaseCa ?? undefined }).db;
  return g.riftDb;
}
