import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../migrate.js";

let container: StartedPostgreSqlContainer | undefined;

/** One Postgres 18 + pgvector for the run; migrated as superuser, tests connect as `rift_app`. */
export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer("pgvector/pgvector:pg18").start();
  const adminUrl = container.getConnectionUri();
  await runMigrations(adminUrl);

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query("alter role rift_app login password 'rift_app_test'");
  await admin.end();

  const appUrl = new URL(adminUrl);
  appUrl.username = "rift_app";
  appUrl.password = "rift_app_test";
  project.provide("adminUrl", adminUrl);
  project.provide("appUrl", appUrl.toString());
}

export async function teardown(): Promise<void> {
  await container?.stop();
}

declare module "vitest" {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
  }
}
