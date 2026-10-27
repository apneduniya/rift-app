// The database endpoint as the portal on Vercel uses it (ADR-0031), checked by local-proof.sh:
// PgBouncer's published port, reached by IP from outside the compose networks, TLS checked
// against the private CA (verify-full), with PgBouncer at ONE server connection, so every client
// below shares the same Postgres session and anything that leaked between transactions would show.
// Runs inside the worker image (it has @rift/db, pg and the DBOS SDK), mounted beside migrate.mjs.
//
//   DB_PROOF_IP, DB_PROOF_NAME   the address (in the certificate) and a name that is not
//   DB_PROOF_CA, DB_PROOF_WRONG_CA   PEM files: the real CA, and another one
//   RIFT_APP_DB_PASSWORD, POSTGRES_PASSWORD
//
// Prints one line per check and exits 1 if any failed. Prints no secret.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DBOSClient } from "@dbos-inc/dbos-sdk";
import { createPool } from "@rift/db";

const pg = createRequire(import.meta.resolve("@rift/db"))("pg");
const env = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const ip = env("DB_PROOF_IP");
const name = env("DB_PROOF_NAME");
const ca = readFileSync(env("DB_PROOF_CA"), "utf8");
const wrongCa = readFileSync(env("DB_PROOF_WRONG_CA"), "utf8");
const app = (host) => `postgres://rift_app:${env("RIFT_APP_DB_PASSWORD")}@${host}:6432/rift`;
const superuser = `postgres://rift:${env("POSTGRES_PASSWORD")}@${ip}:6432/rift`;

let failed = 0;
const say = (line) => process.stdout.write(`${line}\n`);
const ok = (what, detail = "") => say(`ok   ${what}${detail ? `: ${detail}` : ""}`);
const fail = (what, detail) => {
  failed = 1;
  say(`FAIL ${what}: ${detail}`);
};
async function refused(what, connect, pattern) {
  try {
    await connect();
    fail(what, "connected");
  } catch (e) {
    const msg = String(e?.code ?? "") + " " + String(e?.message ?? e);
    if (pattern.test(msg)) ok(what, msg.trim().slice(0, 90));
    else fail(what, `refused, but not as expected: ${msg.slice(0, 160)}`);
  }
}
const once = async (config, sql, params) => {
  const c = new pg.Client(config);
  c.on("error", () => undefined);
  await c.connect();
  try {
    return (await c.query(sql, params)).rows;
  } finally {
    await c.end().catch(() => undefined);
  }
};
const verifyFull = (connectionString, caPem) => {
  const p = createPool(connectionString, { max: 1, ca: caPem });
  return p;
};

// 1. TLS with verify-full against the CA, by IP (the certificate's IP SAN).
const pool = verifyFull(app(ip), ca);
try {
  const [r] = (await pool.query("select current_user as u, current_database() as d")).rows;
  if (r.u === "rift_app" && r.d === "rift") ok("rift_app, verify-full by IP", `${r.u}@${r.d}`);
  else fail("rift_app, verify-full by IP", JSON.stringify(r));
} catch (e) {
  fail("rift_app, verify-full by IP", e.message);
}

// 2. What verify-full must refuse, and what PgBouncer and Postgres must refuse.
await refused(
  "another CA is refused",
  () => verifyFull(app(ip), wrongCa).query("select 1"),
  /self[- ]signed|unable to verify|certificate/i,
);
await refused(
  "a name not in the certificate is refused",
  () => verifyFull(app(name), ca).query("select 1"),
  /ALTNAME|does not match|not in the cert/i,
);
await refused(
  "rift_app without TLS is refused",
  () => once({ connectionString: app(ip), ssl: false }, "select 1"),
  /SSL required|no pg_hba|not allowed|rejected/i,
);
await refused(
  "the superuser rift is refused, even with its password, over TLS",
  () => once({ connectionString: superuser, ssl: { ca } }, "select 1"),
  /rejected|no pg_hba|not allowed|password authentication failed|auth/i,
);
await refused(
  "another database is refused",
  () =>
    once({ connectionString: app(ip).replace(/\/rift$/, "/postgres"), ssl: { ca } }, "select 1"),
  /rejected|no pg_hba|not allowed|no such database|auth/i,
);

// 3. Row-level security through transaction pooling (PGB_POOL_SIZE=1: one Postgres session).
const user = randomUUID();
const asUser = async (p, id, sql, params = []) => {
  const c = await p.connect();
  try {
    await c.query("begin");
    // The DAL's statement (packages/db/src/dal.ts): this transaction only.
    await c.query(
      "select set_config('app.user_id', $1, true), set_config('app.scope', 'private', true), set_config('app.group_id', '', true)",
      [id],
    );
    const rows = (await c.query(sql, params)).rows;
    await c.query("commit");
    return rows;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
};
try {
  await asUser(pool, user, "insert into app.users (id, display_name) values ($1, 'Proof Person')", [
    user,
  ]);
  const mine = await asUser(pool, user, "select count(*)::int as n from app.users where id = $1", [
    user,
  ]);
  const other = verifyFull(app(ip), ca);
  const [leak] = (
    await other.query(
      "select coalesce(current_setting('app.user_id', true), '') as uid, (select count(*)::int from app.users where id = $1) as n",
      [user],
    )
  ).rows;
  const someoneElse = await asUser(
    other,
    randomUUID(),
    "select count(*)::int as n from app.users where id = $1",
    [user],
  );
  await other.end();
  if (mine[0].n === 1) ok("RLS: the user sees their own row through the pooler");
  else fail("RLS: own row", JSON.stringify(mine));
  if (leak.uid === "" && leak.n === 0)
    ok(
      "RLS: the next client on the same server connection inherits no app.user_id and sees nothing",
    );
  else fail("RLS: leak between transactions", JSON.stringify(leak));
  if (someoneElse[0].n === 0) ok("RLS: another user does not see the row");
  else fail("RLS: another user", JSON.stringify(someoneElse));
} catch (e) {
  fail("RLS through the pooler", e.message);
}

// 4. The portal's turn enqueue (apps/web/lib/turns.ts) as rift_app through the pooler: our own
// pool, so DBOS runs no session-level SET. The real queue: the worker picks the turn up, finds no
// such conversation and ends it (local-proof.sh then checks the worker did not restart).
const dbos = await DBOSClient.create({
  systemDatabaseUrl: app(ip),
  systemDatabasePool: verifyFull(app(ip), ca),
  systemDatabaseSchemaName: "dbos",
  applicationName: "rift",
});
const conversation = randomUUID();
const turn = {
  queueName: "turns",
  workflowName: "conversationTurn",
  queuePartitionKey: conversation,
  deduplicationID: `turn:${conversation}`,
  duplicationPolicy: "return-existing",
};
try {
  const first = await dbos.enqueue(turn, conversation, user);
  const again = await dbos.enqueue(turn, conversation, user);
  if (first.workflowID === again.workflowID)
    ok("DBOS enqueue of a turn as rift_app, deduplicated", "same workflow twice");
  else fail("DBOS enqueue dedup", `${first.workflowID} != ${again.workflowID}`);
} catch (e) {
  fail("DBOS enqueue of a turn as rift_app through the pooler", e.message);
}
// Row-level security on DBOS's tables (grantTurnEnqueue): nothing but a queued turn.
const other = randomUUID();
await refused(
  "rift_app cannot queue another workflow",
  () => dbos.enqueue({ ...turn, workflowName: "boxSweep", deduplicationID: `x:${other}` }),
  /row-level security/i,
);
await refused(
  "rift_app cannot queue a turn on another queue",
  () =>
    dbos.enqueue({ ...turn, queueName: "local-proof", deduplicationID: `y:${other}` }, other, user),
  /row-level security/i,
);
await refused(
  "rift_app cannot write inputs for a workflow that is not a queued turn",
  () =>
    pool.query("insert into dbos.workflow_input (workflow_uuid, inputs) values ($1, '[]')", [
      other,
    ]),
  /row-level security/i,
);
await dbos.destroy();
await refused(
  "rift_app cannot read workflow inputs",
  () => pool.query("select inputs from dbos.workflow_input limit 1"),
  /permission denied/i,
);
await refused(
  "rift_app cannot read workflow outputs",
  () => pool.query("select output, error from dbos.workflow_status limit 1"),
  /permission denied/i,
);
await refused(
  "rift_app cannot change a workflow's status",
  () => pool.query("update dbos.workflow_status set status = 'CANCELLED' where false"),
  /permission denied/i,
);
await pool.end();
process.exit(failed);
