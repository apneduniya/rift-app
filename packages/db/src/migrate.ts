import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/** Applies migrations as the migration role (BYPASSRLS), never as `rift_app`. */
export async function runMigrations(connectionString: string): Promise<void> {
  const pool = new pg.Pool({ connectionString, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder, migrationsSchema: "drizzle" });
  } finally {
    await pool.end();
  }
}

/**
 * What `rift_app` needs to put one workflow on DBOS's queue with `DBOSClient.enqueue`, and no
 * more (ADR-0031): the portal on Vercel enqueues a turn after an app is connected from chat, and
 * may log in from outside only as `rift_app`. Insert rows; read back only the status columns the
 * client checks (RETURNING, the deduplication lookup), never `inputs`, `output` or `error`; and the
 * no-op `ON CONFLICT … SET creator_xid` it uses to read an existing row. No access to the other
 * DBOS tables. Row-level security on the two tables limits rift_app to queued `conversationTurn`
 * rows on `turns` (below). Run by the worker as the DBOS owner after `DBOS.launch()` has created or upgraded
 * the schema, on every start, so a DBOS upgrade that adds a table cannot leave the grants behind.
 * Pinned to the statements @dbos-inc/dbos-sdk 5.x runs: an upgrade that needs more makes the
 * portal's enqueue fail quietly (Otie then answers on the person's next message), so the local
 * proof (deploy/staging/local-proof.sh) enqueues through the pooler as `rift_app` to catch it.
 */
export async function grantTurnEnqueue(
  connectionString: string,
  schemaName = "dbos",
  role = "rift_app",
): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const s = client.escapeIdentifier(schemaName);
    const r = client.escapeIdentifier(role);
    await client.query("begin");
    await client.query(`grant usage on schema ${s} to ${r}`);
    await client.query(`grant insert on ${s}.workflow_status, ${s}.workflow_input to ${r}`);
    await client.query(
      `grant select (workflow_uuid, status, name, class_name, config_name, queue_name, executor_id,
        creator_xid, serialization, deduplication_id), update (creator_xid)
       on ${s}.workflow_status to ${r}`,
    );
    await client.query(`grant select (workflow_uuid) on ${s}.workflow_input to ${r}`);
    // Row limits: only a `conversationTurn` on the `turns` queue, waiting to be dequeued, never a
    // running, delayed, child or any other workflow. Without them a holder of the rift_app
    // password could queue any workflow the worker knows, with any arguments, and the worker runs
    // it with its own powers. The table owner and the superuser (the worker's DBOS) bypass RLS.
    const turn = `name = 'conversationTurn' and queue_name = 'turns'`;
    const ofTurn = `exists (select 1 from ${s}.workflow_status w
      where w.workflow_uuid = workflow_input.workflow_uuid
        and w.name = 'conversationTurn' and w.queue_name = 'turns')`;
    const policies: Array<[table: string, policy: string, sql: string]> = [
      [
        "workflow_status",
        "otie_turn_enqueue_insert",
        `for insert to ${r} with check (${turn} and status = 'ENQUEUED' and class_name is null
          and config_name is null and owner_xid is null and parent_workflow_id is null
          and forked_from is null)`,
      ],
      ["workflow_status", "otie_turn_enqueue_select", `for select to ${r} using (${turn})`],
      [
        "workflow_status",
        "otie_turn_enqueue_update",
        `for update to ${r} using (${turn}) with check (${turn})`,
      ],
      ["workflow_input", "otie_turn_enqueue_insert", `for insert to ${r} with check (${ofTurn})`],
      // `ON CONFLICT DO NOTHING` also checks the new row against SELECT policies. The column grant
      // still keeps `inputs` unreadable.
      ["workflow_input", "otie_turn_enqueue_select", `for select to ${r} using (${ofTurn})`],
    ];
    for (const table of ["workflow_status", "workflow_input"])
      await client.query(`alter table ${s}.${table} enable row level security`);
    for (const [table, policy, sql] of policies) {
      const p = client.escapeIdentifier(policy);
      await client.query(`drop policy if exists ${p} on ${s}.${table}`);
      await client.query(`create policy ${p} on ${s}.${table} ${sql}`);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env["MIGRATION_DATABASE_URL"];
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set");
  await runMigrations(url);
}
