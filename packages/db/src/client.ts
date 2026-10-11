import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.js";

export type Database = NodePgDatabase<typeof schema>;

/**
 * Connects as the application role (`rift_app`), which never bypasses row-level security.
 * Use the DAL (`withUser`, system functions) for every query.
 */
export function createDatabase(
  connectionString: string,
  max = 10,
): { db: Database; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max });
  return { db: drizzle(pool, { schema }), pool };
}
