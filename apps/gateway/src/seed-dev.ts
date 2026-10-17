/**
 * Local development only: creates Rift users for fake people so they can chat with Rift in the
 * WhatsApp simulator without onboarding. Never run against staging or production.
 *
 *   MIGRATION_DATABASE_URL=… pnpm --filter @rift/gateway seed-dev "Priya:+99900000001" "Arjun:+99900000002"
 *
 * People given together share one household.
 */
import { uuidv7 } from "@rift/core";
import pg from "pg";

const url = process.env["MIGRATION_DATABASE_URL"];
if (!url) throw new Error("MIGRATION_DATABASE_URL is not set");
if (/amazonaws|rift-prod|rift-staging/.test(url))
  throw new Error("seed-dev refuses to run against a deployed database");

const people = process.argv.slice(2).map((arg) => {
  const [name, phone] = arg.split(":");
  if (!name || !phone?.startsWith("+999"))
    throw new Error(`Use "Name:+999…" (fake numbers only): ${arg}`);
  return { name, phone };
});

const client = new pg.Client({ connectionString: url });
await client.connect();
const household = uuidv7();
await client.query("insert into app.households (id, name) values ($1, 'Dev family')", [household]);
let seeded = 0;
for (const p of people) {
  const existing = await client.query(
    "select user_id from app.channel_identities where channel = 'whatsapp' and external_id = $1",
    [p.phone],
  );
  if (existing.rowCount) {
    process.stdout.write(`${p.name} (${p.phone}) already exists\n`);
    continue;
  }
  const id = uuidv7();
  await client.query(
    "insert into app.users (id, display_name, status, onboarding_step) values ($1, $2, 'active', null)",
    [id, p.name],
  );
  await client.query(
    "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
    [uuidv7(), id, p.phone],
  );
  // The first person seeded runs the family (admin); the next one is the co-admin, then children.
  const role = seeded === 0 ? "admin" : seeded === 1 ? "co_admin" : "child";
  seeded += 1;
  await client.query(
    "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, $4)",
    [uuidv7(), household, id, role],
  );
  // The local box runs Claude Code with the developer's own sign-in, so mark a plan connected.
  await client.query(
    "insert into app.ai_plans (id, owner_user_id, provider, plan_type, status, signed_in_at) values ($1, $2, 'claude', 'dev', 'connected', now())",
    [uuidv7(), id],
  );
  process.stdout.write(`${p.name} (${p.phone}) → user ${id}\n`);
}
await client.end();
