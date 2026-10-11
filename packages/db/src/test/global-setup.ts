import type { TestProject } from "vitest/node";
import { startTestDatabase, type TestDatabase } from "../testing.js";

let db: TestDatabase | undefined;

/** One Postgres 18 + pgvector for the run; migrated as superuser, tests connect as `rift_app`. */
export async function setup(project: TestProject): Promise<void> {
  db = await startTestDatabase();
  project.provide("adminUrl", db.adminUrl);
  project.provide("appUrl", db.appUrl);
}

export async function teardown(): Promise<void> {
  await db?.stop();
}

declare module "vitest" {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
  }
}
