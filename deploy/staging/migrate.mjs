// The staging migrate job (deploy/staging/compose.yml, service `migrate`), run only through the
// wrapper so a failure reaches the alarm:
//   infra/scripts/migrate.sh docker compose … run --rm migrate
// Runs inside the worker image, mounted at /opt/otie/worker/migrate.mjs so `@rift/db` resolves.
//
// 1. Applies pending migrations as the migration role (MIGRATION_DATABASE_URL; @rift/db/migrate).
// 2. Gives `rift_app` (created NOLOGIN by migration 0000) its login and the password from
//    RIFT_APP_DB_PASSWORD, on every run, so a rotated password in Parameter Store takes effect at
//    the next deploy. Prints no values.
import { createRequire } from "node:module";
import { runMigrations } from "@rift/db/migrate";

const url = process.env["MIGRATION_DATABASE_URL"];
const appPassword = process.env["RIFT_APP_DB_PASSWORD"];
if (!url) throw new Error("MIGRATION_DATABASE_URL is not set");
if (!appPassword || appPassword.length < 24)
  throw new Error("RIFT_APP_DB_PASSWORD is not set (≥ 24 characters)");

await runMigrations(url);
process.stdout.write("migrate: migrations applied\n");

// `pg` is a dependency of @rift/db, not of the worker, so resolve it from there.
const pg = createRequire(import.meta.resolve("@rift/db/migrate"))("pg");
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(`alter role rift_app login password ${client.escapeLiteral(appPassword)}`);
} finally {
  await client.end();
}
process.stdout.write("migrate: rift_app login set\n");
