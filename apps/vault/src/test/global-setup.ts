import { startTestDatabase, type TestDatabase } from "@rift/db/testing";
import type { TestProject } from "vitest/node";

let db: TestDatabase | undefined;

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
