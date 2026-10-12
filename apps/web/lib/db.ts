import "server-only";
import { createDatabase, type Database } from "@rift/db";
import { config } from "./config";

/** One pool per server process; kept on globalThis so dev hot reloads don't leak connections. */
const g = globalThis as typeof globalThis & { riftDb?: Database };

export function db(): Database {
  g.riftDb ??= createDatabase(config().databaseUrl, 5).db;
  return g.riftDb;
}
