import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { uuidv7 } from "@rift/core";
import pg from "pg";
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
