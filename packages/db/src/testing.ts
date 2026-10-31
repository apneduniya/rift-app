import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import type { Database } from "./client.js";
import { type Tx, withSystem } from "./dal.js";
import { runMigrations } from "./migrate.js";

/**
 * Test-only: Postgres 18 + pgvector in a container, migrated as superuser, with a login for
 * `rift_app` so tests run under the same row-level security as the services.
 */
export interface TestDatabase {
  adminUrl: string;
  appUrl: string;
  stop(): Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    "pgvector/pgvector:pg18",
  ).start();
  const adminUrl = container.getConnectionUri();
  await runMigrations(adminUrl);
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query("alter role rift_app login password 'rift_app_test'");
  await admin.end();
  const appUrl = new URL(adminUrl);
  appUrl.username = "rift_app";
  appUrl.password = "rift_app_test";
  return { adminUrl, appUrl: appUrl.toString(), stop: async () => void (await container.stop()) };
}

/** Runs statements as the superuser (bypassing RLS), the way an admin script would. */
export async function seed(
  adminUrl: string,
  statements: Array<[string, unknown[]]>,
): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    for (const [text, values] of statements) await client.query(text, values);
  } finally {
    await client.end();
  }
}

/** One query as the superuser (bypassing RLS and grants), for checking system-only tables. */
export async function adminQuery<T>(
  adminUrl: string,
  text: string,
  values: unknown[],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

export async function seedUser(
  adminUrl: string,
  displayName: string,
  timeZone = "Asia/Singapore",
): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.users (id, display_name, time_zone) values ($1, $2, $3)",
      [id, displayName, timeZone],
    ],
  ]);
  return id;
}

/*
 * Shared queues in tests. The test files of a package run in parallel against one database, and
 * the sweeps' claims are global: they take every row that is due, not just the test's own, and
 * `SKIP LOCKED` leaves out rows another transaction holds. A test that runs a claim does so in
 * one of three ways (packages/db/README.md, Tests):
 * - `claimRolledBack`, when it only needs to see what the claim returns;
 * - `holdTestQueue` for the whole file, when the claim must commit (the test then runs the job);
 * - a scope the claim already has, such as the gateway's shard: one shard per claiming file.
 */

class RolledBack extends Error {
  constructor(readonly value: unknown) {
    super("rolled back");
  }
}

/**
 * Runs a sweep claim (`dueWeekRefreshes`, `dueSchoolRefreshes`, `dueHandoverSyncs`) and always
 * rolls it back, so it never takes another file's rows away before that file looks. It holds one
 * advisory lock for the transaction, so no claim runs while another file's claim holds rows
 * `FOR UPDATE`. Several claims in `fn` share the transaction, so "claimed once, then not due"
 * still shows. Use a limit well above the number of rows the suite creates: nothing is ever
 * claimed for real, so every test's rows stay due.
 */
export async function claimRolledBack<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    await withSystem(db, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('rift-test:sweep-claims'))`);
      throw new RolledBack(await fn(tx));
    });
  } catch (e) {
    if (e instanceof RolledBack) return e.value as T;
    throw e;
  }
  throw new Error("claimRolledBack: no result");
}

/** Queues whose claims some tests must commit (they then run the claimed job). */
export type TestQueue = "browser_tasks";

/** Long enough for another file holding the same queue to finish (waiting counts as hook time). */
export const HOLD_QUEUE_TIMEOUT_MS = 600_000;

/**
 * Holds a queue for a whole test file. Call it in the file's first `beforeAll`, before anything
 * creates rows in the queue, with {@link HOLD_QUEUE_TIMEOUT_MS}, and call the returned release in
 * `afterAll`. The files of a package that create or claim rows in the same queue then run one
 * after another, so a committed claim, or a sweep's plain UPDATE (`lostBrowserTasks` failing
 * expired leases), never takes or changes another file's rows mid-test. It is a session advisory
 * lock on its own connection, keyed apart from `claimRolledBack`'s, so the two never wait on each
 * other. Rows a previous file left behind can still be claimed: assertions look for the test's
 * own ids only.
 */
export async function holdTestQueue(
  adminUrl: string,
  queue: TestQueue,
): Promise<() => Promise<void>> {
  const key = `rift-test:queue:${queue}`;
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query("select pg_advisory_lock(hashtext($1))", [key]);
  return async () => {
    try {
      await client.query("select pg_advisory_unlock(hashtext($1))", [key]);
    } finally {
      await client.end();
    }
  };
}
