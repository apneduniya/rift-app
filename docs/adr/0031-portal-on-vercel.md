# ADR-0031: Host the portal on Vercel; reach the server's Postgres through a public, TLS-only PgBouncer as `rift_app`

- **Status:** Accepted 2026-10-27 (Adarsh). He decided the hosting (Vercel for the portal, Postgres self-hosted; Context) and accepted this design: the public PgBouncer endpoint, the DBOS grants and the OIDC scope. Applied on AWS and Vercel 2026-10-27: port 6432 open, `otie-portal` deployed in `sin1`, the portal reaching Postgres over TLS as `rift_app`.
- **Date:** 2026-10-27
- **Deciders:** Adarsh (Vercel for the portal, Postgres stays self-hosted); technical shape: Harshith
- **Notion record:** to be logged
- **Related:** ADR-0007 (data platform, RLS, KMS), ADR-0010 §4 (portal actions through the toolhost), ADR-0011 (Next.js portal), ADR-0012 (hosting; "As built 2026-10-27" amends it), ADR-0016 (toolhost on the internet), ADR-0019, ADR-0022 (shared and live pages), ADR-0025 (vault origin)

## Context

- Staging runs everything on one EC2 server (`rift-test-vm`, 2 vCPU, 8 GB) with Docker Compose and Caddy (ADR-0012, "As built 2026-10-24"). The portal (`apps/web`, Next.js 16) was one container there.
- **Decision (Adarsh, 2026-10-27):** the portal moves to **Vercel**: team `<team-slug>` (Pro), project `otie-portal`, functions in `sin1`, served at `https://app.heyotie.com`. Shared result pages (`PAGE_BASE_URL`, `/p/<token>`) are served by the portal too, so they move with it, at `https://share.heyotie.com`.
- **Postgres stays self-hosted on the EC2 server.** No managed database (Adarsh). The vault (`vault.heyotie.com`), the toolhost (`tools.heyotie.com`), the gateway and the worker stay on the server.
- What the portal needs from the server, found in the code:
  - **Postgres** as `rift_app`: every page and action through the DAL (`withUser`: `set_config(…, true)`, per transaction), plus one DBOS enqueue (`apps/web/lib/turns.ts`) after an app is connected from chat. Until now the DBOS URL was the superuser `rift`.
  - **The toolhost:** only `POST /portal` (`lib/portal-actions.ts`: Approvals answers, Undo, Family Week actions), each call a portal-action token (HMAC with `PORTAL_ACTION_KEY`, one member and one row, 60 s).
  - **KMS:** two keys only. `BOX_SECRET_KMS_KEY_ID` (box secrets, through `@rift/box-runtime`) and `SCHOOL_FEED_KMS_KEY_ID` (school calendar links). Not the WhatsApp or vault keys.
  - **Boat's API** (sign-in starts in the household's box) and Composio, Resend, Google, Microsoft: plain HTTPS, unchanged.
- Vercel's functions have no fixed outbound addresses on our plan, so whatever the portal reaches on the server is reachable from the whole internet. The host's old Postgres 16 holds `127.0.0.1:5432` and stays untouched.

## Decision drivers

1. Nothing an attacker can reach gives more than `rift_app` already gives the services: RLS on every row, no superuser from outside.
2. No static secrets that don't already exist: no AWS access keys.
3. Bounded load on a small shared server: Postgres's connections and memory can't be exhausted by many function instances.
4. Minimal change to working code: the same DAL, the same toolhost auth, the self-hosted Docker path kept.
5. Vendor isolation: Vercel specifics stay in `apps/web` and `deploy/`.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **A. PgBouncer on a public port, TLS required (private CA, verify-full), only `rift_app`; toolhost `/portal` through Caddy; KMS through Vercel OIDC** | One small container; transaction pooling bounds Postgres connections whatever Vercel scales to; no new vendor | The database protocol is on the internet (password-guessing, handshake load); a second internet path to the toolhost |
| B. Expose Postgres directly | Nothing to run | No pooling: each function instance holds connections; harder to restrict to one role without touching every service's `pg_hba` |
| C. A data API on the server for the portal | No database port on the internet | Rewrites every portal query; large change to working code |
| D. Vercel Secure Compute or static IPs, then restrict the security group | The port is closed to everyone else | Extra cost; Secure Compute is Enterprise. Kept as a later hardening step (below) |
| E. Managed Postgres | — | Excluded by the decision |

## Decision

**1. Portal on Vercel.** `apps/web/vercel.json`: `regions: ["sin1"]`, a filtered pnpm install, `turbo run build --filter "@rift/web..."` (the workspace packages build to `dist/` first), and `turbo query affected` as the ignore step. Root Directory `apps/web`, Node 24. `app.heyotie.com` and `share.heyotie.com` are both domains of the one project. The Caddy rules for the shared-pages host move into `next.config.ts` as host-conditioned redirects from `PAGE_BASE_URL` and `PUBLIC_URL`, read at build: on the share host only `/p/<token>` is served, live pages go to the portal, anything else to its home. The CSP is unchanged (`form-action` still adds `VAULT_PUBLIC_URL`'s origin, read at build). Client addresses for rate limits come from `x-real-ip` (`TRUSTED_IP_HEADER`), which Vercel sets and overwrites. The Docker image (`apps/web/Dockerfile`, standalone output) stays, for running the portal anywhere else, but staging no longer builds or runs it.

**2. Public database endpoint: PgBouncer on the server's Elastic IP, port 6432** (`deploy/staging/pgbouncer/`):
- **TLS required** (`client_tls_sslmode = require`). The certificate is ECDSA P-256 from a **private CA** made by `deploy/staging/db-tls.sh` on the operator's machine. Its SANs are the Elastic IP (Parameter Store `DB_PUBLIC_IP`; never in the repository) and `db.heyotie.com` (for later; no DNS record yet). The CA key stays offline with the operator: never in the repository, on the server or in Parameter Store. The server key (SecureString) and certificate (String) are in Parameter Store as base64 (`DB_TLS_KEY_B64`, `DB_TLS_CERT_B64`), reach PgBouncer through the env file, and are written to a tmpfs at start. The portal gets the CA PEM (`DATABASE_CA_PEM`) and verifies chain and IP (verify-full). `ssl*` URL parameters are dropped in code, because node-postgres would let them replace the CA.
- **Only `rift_app`, only to `rift`, with SCRAM.** PgBouncer's HBA file allows exactly `hostssl rift rift_app`, and its auth file holds only `rift_app`. Postgres's own `pg_hba.conf` then refuses everything but `rift_app` → `rift` from PgBouncer's fixed address (`172.30.53.53` on a fixed `db` subnet), so a PgBouncer misconfiguration still can't let the superuser in. The superuser `rift` (migrations, DBOS) and the migrate job log in only on the compose network. Postgres stays unpublished.
- **Transaction pooling, bounded.** `default_pool_size = max_db_connections = 10` (`PGB_POOL_SIZE`), `max_client_conn = 200`, `query_wait_timeout = 15 s`, `idle_transaction_timeout = 15 s` (60 s until 2026-10-29: page loads cut off mid-transaction held the whole pool for a minute), `mem_limit 64m`. The portal opens at most 5 + 2 connections per function instance. Postgres keeps `max_connections = 100` and `shared_buffers = 256MB`.
- **Session state.** Already verified: the DAL sets `app.*` per transaction. Checked for this decision: the portal and the packages it uses issue no session-level `set_config`/`SET`, no `LISTEN`, no session advisory locks and no named prepared statements. The DBOS client issues one session-level `SET idle_in_transaction_session_timeout` on connections of a pool it creates. So the portal hands DBOS its own pool (TLS, two connections); PgBouncer's `idle_transaction_timeout` covers the same need. The client never `LISTEN`s, and an enqueue is one transaction. So DBOS needs no direct (unpooled) connection.
- **DBOS as `rift_app`.** `DBOS_DATABASE_URL` on Vercel is the same `rift_app` URL. The worker grants `rift_app` exactly what `DBOSClient.enqueue` runs, after `DBOS.launch()` on every start (`grantTurnEnqueue` in `@rift/db/migrate`): `INSERT` on `dbos.workflow_status` and `dbos.workflow_input`; `SELECT` on the status columns the client reads back; `UPDATE (creator_xid)` for its no-op upsert. Never `inputs`, `output` or `error`, and no other DBOS table. Row-level security on those two tables then limits `rift_app` to what the portal does: insert a `conversationTurn` on the `turns` queue, in state `ENQUEUED`, with no class, config, owner, parent or fork, and its input row; read and no-op-update only such rows. The worker's DBOS runs as the superuser, which bypasses RLS. So a holder of the `rift_app` password (every service, and now Vercel) can queue a turn for a conversation id and user id they supply, as the portal can, and nothing else: no other workflow, queue or state. That turn runs as `conversationTurn` always runs, on that conversation's stored messages.

**3. The portal → toolhost: `POST /portal` on `tools.heyotie.com`.** Caddy passes only `POST /portal` with a body of at most 1 KiB, besides boxes' `/mcp`. `/jobs` and `/health` stay internal. Auth is the existing portal-action token: the toolhost verifies it on every call, then loads, checks and runs the action through the same code as the chat (ADR-0010 §4). The portal's `TOOLHOST_URL` is `https://tools.heyotie.com`.

**4. KMS without static keys: Vercel OIDC → IAM role `otie-portal-vercel`.** IAM OIDC provider `https://oidc.vercel.com/<team-slug>` (team issuer mode), audience `https://vercel.com/<team-slug>`. The trust policy is limited to `sub = owner:<team-slug>:project:otie-portal:environment:production`; previews get no role and no database variables. The role may `kms:GenerateDataKey` and `kms:Decrypt` on the box-secret and school-feed keys only, with 1-hour sessions. In code: `@rift/crypto`'s `kmsClient(keyId, { credentials })` is the one place a KMS client is built for these keys. It takes the region from the key ARN and an optional credentials provider. `schoolFeedKeysFromEnv` and `@rift/box-runtime`'s `keyProviderFor`/`boxesFromEnv` take it as an option, so the server's services keep the SDK's default chain (the instance role). Only `apps/web/lib/aws.ts` imports `@vercel/oidc-aws-credentials-provider` (Apache-2.0), when `AWS_ROLE_ARN` is set.

**5. Environment.** Parameter Store `/rift/nonprod/*` stays the source of every shared value. `deploy/staging/vercel-env.sh` copies the portal's set to Vercel's Production environment, with values on stdin only. The table is in `deploy/staging/README.md`, "The portal on Vercel"; the AWS and Vercel steps are in `deploy/staging/vercel.md`.

**We will not:** publish Postgres itself; let any role but `rift_app` log in from outside; give the portal static AWS keys, or the WhatsApp or vault keys; expose `/jobs` or `/health` on the tools host; or put the CA key anywhere but the operator's machine.

## Consequences

- Positive:
  - The portal scales and deploys independently of the server, and the server no longer runs it (≈ 1 GB of memory limit freed).
  - The database endpoint gives an attacker no more than `rift_app` with RLS, and Postgres's connection budget is fixed whatever Vercel does.
  - No AWS access key exists for the portal; CloudTrail names the role on every KMS call.
- Negative / accepted risks:
  - **The Postgres protocol is reachable from the internet.** Password-guessing is hopeless (64 hex characters, SCRAM), and since 2026-10-27 a host firewall rule drops new connections from one address above 60 a minute (burst 120; `deploy/staging/db-ratelimit.sh`), so one source can't use up `max_client_conn`. A flood spread over many addresses is still bounded only by `max_client_conn`.
  - **`RIFT_APP_DB_PASSWORD` now lives in a third place** (the Vercel project). Its holder can act as any user they can name, as every service can. Rotating it means the server, then Vercel, then a portal redeploy, with a short gap.
  - **A second internet path to the toolhost** (`/portal`). A portal-action token seen in transit can be replayed within its 60 seconds, and only for its one member and row.
  - **The certificate pins the Elastic IP.** A new address means a new certificate. `db.heyotie.com` is already in it for when DNS exists.
  - **The DBOS grants are pinned to `@dbos-inc/dbos-sdk` 5.x's statements.** An upgrade that needs more makes the portal's enqueue fail quietly: Otie answers on the person's next message instead. The local proof enqueues through the pooler as `rift_app` to catch it.
  - **Previews can't use the database or KMS** (no role, no variables). Preview builds still run, and their pages fail at run time.
  - The portal's logs leave CloudWatch for Vercel; the `/otie/staging/web` log group stays, unused.
- Follow-ups (owner):
  - Adarsh: apply `deploy/staging/vercel.md` (Elastic IP check, port 6432, `db-tls.sh --put`, the OIDC provider and role, the project, domains, env).
  - Harshith: if Vercel's static IPs are bought, restrict 6432 in the security group to them.
  - Harshith: on `db.heyotie.com` DNS, switch `DATABASE_URL` to the name (already in the certificate).
  - Harshith: renew the server certificate before its 2-year expiry (`db-tls.sh --put`, `deploy.sh --skip-build`).

## Validation

- `deploy/staging/local-proof.sh` (`db-proof.mjs`) runs with PgBouncer at one Postgres connection, so every client shares one session. It checks:
  - verify-full by IP works, and another CA, a wrong name and plain TCP are refused;
  - `rift` with its real password, and other databases, are refused;
  - a user's row is visible in their transaction, and the next client on the same server connection inherits no `app.user_id` and sees nothing;
  - a DBOS enqueue of a turn as `rift_app` works and deduplicates; another workflow, another queue and stray inputs are refused by RLS; workflow inputs, outputs and status updates are denied;
  - the tools host's `/portal` accepts a real portal-action token and refuses everything else.
- On Vercel, `vercel.md` step 7: sign-in, sign-up to the plan step (Boat and KMS), an Approvals answer, the share host's redirects, and CloudTrail's `AssumeRoleWithWebIdentity`.
- Revisit if PgBouncer's logs show sustained unauthenticated load, if Vercel offers fixed egress on our plan, or when production moves to the ECS layout (ADR-0012), where a private link replaces the public port.

## References

- Vercel: [Connect to AWS with OIDC](https://vercel.com/docs/oidc/aws) (issuer, audience, `sub` format, `@vercel/oidc-aws-credentials-provider`, `AWS_REGION`) · [Request headers](https://vercel.com/docs/headers/request-headers) (`x-real-ip`, `X-Forwarded-For` overwritten)
- PgBouncer: [configuration](https://www.pgbouncer.org/config.html) (`auth_type = hba`, `client_tls_sslmode`, transaction pooling, `idle_transaction_timeout`)
- Turborepo (installed 2.11.7 docs): `turbo query affected`, strict environment mode
- `deploy/staging/README.md` ("The portal on Vercel", "Security trade-offs" 2, 4, 9), `deploy/staging/vercel.md`
