# Operations runbook: images, migrations, alerting

How the v1 single server ([ADR-0012](../adr/0012-hosting-and-environments.md), "v1 deployment") is built and watched, and what to do when an alarm fires. Boxes have their own runbook: [box-manager.md](box-manager.md). WhatsApp pairing: [whatsapp-live.md](whatsapp-live.md).

Status: the pieces below are in the repository and checked locally. Nothing is deployed yet. Staging runs on one EC2 server (`rift-test-vm`) with Docker Compose: [deploy/staging/README.md](../../deploy/staging/README.md) is its runbook (first-time setup, WhatsApp pairing, deploy, logs, rollback), checked locally with `deploy/staging/local-proof.sh` but not yet run on the server. The portal runs on Vercel and reaches the server through PgBouncer and the tools host ([ADR-0031](../adr/0031-portal-on-vercel.md), [vercel.md](../../deploy/staging/vercel.md)); its image below is for running it anywhere else. Production still waits for the AWS account (DEC-6).

## Images

| Service | Dockerfile | Built |
|---|---|---|
| Portal (`apps/web`) | [apps/web/Dockerfile](../../apps/web/Dockerfile) | Next.js standalone output, Node 24, non-root (uid 10001), health check on `/signin` |
| Household box (`apps/box`) | [apps/box/Dockerfile](../../apps/box/Dockerfile) | Box agent and the pinned CLIs (ADR-0016) |
| Gateway (`apps/gateway`) | [apps/gateway/Dockerfile](../../apps/gateway/Dockerfile) | Node 24, non-root, health check on `/health` (127.0.0.1 inside); `dist/wa-pair.js` for pairing; no volume (auth state is in Postgres) |
| PgBouncer (staging) | [deploy/staging/pgbouncer/Dockerfile](../../deploy/staging/pgbouncer/Dockerfile) | Alpine's PgBouncer, non-root, config written at start into a tmpfs; the portal's database endpoint (ADR-0031) |
| Worker (`apps/worker`) | [apps/worker/Dockerfile](../../apps/worker/Dockerfile) | Node 24, non-root; no HTTP, so the health check is "Postgres reachable" |
| Toolhost (`apps/toolhost`) | [apps/toolhost/Dockerfile](../../apps/toolhost/Dockerfile) | Node 24, non-root, health check on `/health` |
| Vault (`apps/vault`) | [apps/vault/Dockerfile](../../apps/vault/Dockerfile) | Node 24, non-root, health check on `/health`; listens on `0.0.0.0` |
| WhatsApp simulator (`apps/wa-sim`) | [apps/wa-sim/Dockerfile](../../apps/wa-sim/Dockerfile) | Test tool for a stack without the real number (Compose profile `sim`); never production |

Staging and production run household boxes on Boat from the box template (`BOAT_TEMPLATE`, [box-manager.md](box-manager.md)), so no server builds or runs the box image; it is for local and CI checks.

Build the portal from the repository root, once per environment, because `next build` bakes the vault's origin into the CSP. `actions.key` holds the environment's Server Actions key (base64 AES; the same in every build), passed as a build secret so it never lands in the image:

```bash
docker build -f apps/web/Dockerfile \
  --build-arg VAULT_PUBLIC_URL=https://vault.example.com \
  --secret id=next_actions_key,src=./actions.key \
  -t otie-web:<commit> .
docker run --rm --env-file web.env -p 127.0.0.1:3000:3000 otie-web:<commit>
```

The run-time environment is listed at the top of the Dockerfile; the full table is in [apps/web/README.md](../../apps/web/README.md#environment). Secrets come from SSM Parameter Store at start, never from the image.

## Deploy order

1. Build images tagged by commit (ADR-0012: one-command rollback to the previous tag).
2. **Migrations, only through the wrapper**, so a failure always reaches the alarm:
   `OTIE_ENV=prod MIGRATION_DATABASE_URL=… infra/scripts/migrate.sh`.
   It runs `pnpm --filter @rift/db db:migrate` (or the command you pass) and publishes `MigrationFailed` 0 or 1. Migrations are expand → contract (ADR-0012), so the old containers keep working until step 3.
3. Restart the containers on the new tag. The gateway stops before it starts (one socket per number).

On staging, `deploy/staging/deploy.sh` does all three: the migrate step is `infra/scripts/migrate.sh docker compose … run --rm migrate` (the job also sets the `rift_app` login), and rollback is `OTIE_TAG=<previous> deploy.sh --skip-build`. Staging runs boxes on Boat (`BOX_MODE=boat`, `otie-box-v4`), with wake on the first message on, as production will. Boxes call the toolhost's `/mcp` through Caddy on `STAGING_TOOLS_HOST`; nothing else of the toolhost is public.

## Alerting

Everything is CloudWatch and one SNS topic with email subscriptions ([infra/alarms.yaml](../../infra/alarms.yaml)); no other vendor. About $0.20 a month per environment inside CloudWatch's free tier, ≈ $4.20 without it ([cost-model.md](cost-model.md#alerting)).

### Where each signal comes from

| Signal | Source | Metric (namespace `Otie/<env>`) |
|---|---|---|
| A parent's own WhatsApp refused (403, possible ban; ADR-0030) | gateway log line `own whatsapp <session>: ended (forbidden)` → metric filter | `OwnWaForbidden` |
| The Otie number refused (403) | gateway log `whatsapp: HALTED (403 forbidden …)` → metric filter | `OtieNumberForbidden` |
| The Otie number halted (401, 440, 403) | gateway log `whatsapp: HALTED` → metric filter | `OtieNumberHalted` |
| The Otie number disconnected | probe: gateway `/health` `connected` | `GatewayConnected` |
| Gateway or toolhost unhealthy | probe: `/health` answers inside each container | `GatewayHealthy`, `ToolhostHealthy` |
| Gateway memory | probe: `docker stats` of the gateway; `/health` `ownWhatsApp.sessions` | `GatewayMemoryMiB`, `OwnWaSessions` |
| Box failing to start | probe: turns failed in the last minute with `box_provider`, `box_unhealthy` or `box_error` (`turns.outcome`) | `BoxStartFailures` |
| Someone got a couldn't-finish reply twice in an hour | probe: people with 2 or more `<turn>:note` or `<turn>:no_reply` rows in the outbox in the last hour | `PeopleSeeingErrors` |
| Turns that never finished | probe: turns still `assembling`, `dispatched` or `running` 30 minutes after their last update (updated in the last day) | `StuckTurns` |
| Migration failed | `infra/scripts/migrate.sh` | `MigrationFailed` |
| Nightly backup failed | `infra/scripts/pg-backup.sh` (cron, 18:30 UTC) | `BackupFailed` |

The probe ([infra/probe/otie-probe.sh](../../infra/probe/otie-probe.sh)) runs every minute from a systemd timer. It reads only numbers: no ids, names or message text leave the server. The gateway's `/health` listens on 127.0.0.1 inside its container, so the probe calls it with `docker exec` and the container's own Node. Try it without AWS: `OTIE_ENV=staging PROBE_DRY_RUN=1 infra/probe/otie-probe.sh`.

### Alarms

| Alarm (`otie-<env>-…`) | Fires when | Section below |
|---|---|---|
| `own-whatsapp-forbidden` | any linked phone ends with 403 | Own WhatsApp forbidden |
| `otie-number-forbidden` | the Otie number halts with 403 | Otie number banned |
| `otie-number-halted` | the Otie number halts (401, 440 or 403) | Otie number disconnected |
| `otie-number-disconnected` | `connected` is false for 2 minutes, or (prod) the probe is silent | Otie number disconnected |
| `gateway-unhealthy`, `toolhost-unhealthy` | `/health` doesn't answer for 2 minutes, or (prod) the probe is silent | Gateway or toolhost unhealthy |
| `box-start-failures` | 3 or more turns in 15 minutes fail because the box wouldn't start | Box failing to start |
| `people-seeing-errors` | anyone got the couldn't-finish reply twice or more in the last hour | People seeing errors |
| `stuck-turns` | a turn is still unfinished 30 minutes after its last update | Stuck turns |
| `migration-failed` | a migration run exits non-zero | Migration failed |
| `backup-failed` | the nightly backup fails, or reports nothing for a whole UTC day | Backup failed |
| `gateway-memory` | gateway above `GatewayMemoryAlarmMiB` (default 1024) for 5 minutes | Gateway memory |
| `own-whatsapp-sessions` | more than 80 linked-phone sessions on the gateway (ADR-0030, t4g.medium) | Gateway memory |
| `own-whatsapp-memory-per-session` | (memory − idle baseline) / sessions above 12 MiB for 15 minutes, only with 20 or more sessions | Gateway memory |

In prod, the health alarms treat a silent probe as failing, so a dead probe or server pages too. Staging is stopped outside working hours (ADR-0012), so there a silent probe leaves them unchanged. The OK email for those tells you when it recovered.

### Set up once (needs a person with AWS access)

1. Deploy the stack per environment:
   `aws cloudformation deploy --region ap-southeast-1 --stack-name otie-alarms-prod --template-file infra/alarms.yaml --parameter-overrides Environment=prod AlertEmail=<team address>`.
   **Confirm the subscription email** AWS sends; until then nothing is delivered.
2. Ship container logs to the log groups: in each service's Compose entry, `logging: {driver: awslogs, options: {awslogs-region: ap-southeast-1, awslogs-group: /otie/<env>/<service>}}` (done in `deploy/staging/compose.yml`). `docker logs` still works through Docker's dual logging.
3. Instance role: `cloudwatch:PutMetricData` (probe and migrate wrapper), `logs:CreateLogStream` and `logs:PutLogEvents` on `/otie/<env>/*`. Then check that logs arrive (`aws logs describe-log-streams --log-group-name /otie/<env>/worker`): Docker's `non-blocking` awslogs mode drops them quietly when the role can't write (staging, until 2026-11-06: a broken ARN in the policy, so the log-filter alarms were blind too).
4. Name the containers `otie-gateway`, `otie-toolhost`, `otie-postgres` (or set `GATEWAY_CONTAINER`, `TOOLHOST_CONTAINER`, `POSTGRES_CONTAINER` in `/etc/otie/probe.env`).
5. Install the probe: copy `infra/` to `/opt/otie/infra`, create the `otie-probe` user in the `docker` group, write `/etc/otie/probe.env` with `OTIE_ENV=prod`, copy `infra/probe/otie-probe.{service,timer}` to `/etc/systemd/system`, then `systemctl enable --now otie-probe.timer`. Check with `journalctl -u otie-probe`.
6. After a week, set `GatewayBaselineMiB` to the gateway's measured memory with no linked phones, and re-deploy the stack.

### When an alarm fires

#### Own WhatsApp forbidden

WhatsApp refused a parent's own account (403). It may be restricted or banned, and it is their real number (ADR-0030 "Risks").

- The session has already ended like an unlink: keys wiped, saved messages kept, the portal shows "WhatsApp refused the link; check your phone". It never reconnects by itself.
- Do not relink it for them. Check `audit_events` (`own_wa.unlinked`, reason `forbidden`) for how many people it hit. One person: nothing more to do. Two or more within a day: set `OWN_WA_READ=0` on the gateway, toolhost and portal (the kill switch, ADR-0030 §11) and raise it with the founders. ADR-0030's "Revisit if" applies.

#### Backup failed

The nightly `pg_dump` to S3 failed or didn't run, so the newest backup is more than a day old.

1. On the server: `tail /var/log/otie-pg-backup.log`. No new line means cron didn't run it: check `/etc/cron.d/otie-pg-backup` exists and the server was up at 18:30 UTC.
2. Run it by hand as in `deploy/staging/README.md`, "Backups"; the alarm clears with the next day's report.
3. A failed dump is usually disk, the instance role's S3 write, or `otie-postgres` being down (`docker ps`).

#### Otie number banned

The Otie number halted with 403. Follow ADR-0002 §5 (ban response). The gateway stays halted, even after a restart.

1. Check the Otie number's phone first.
2. If it's only restricted, wait it out, then `pnpm --filter @rift/gateway wa:resume`. If it's banned, re-pair a replacement with `wa:unpair` and `wa:pair` ([whatsapp-live.md](whatsapp-live.md)).
3. Users are reached by email and the portal banner (architecture overview, "Rift number banned or logged out").

#### Otie number disconnected

- `otie-number-halted` without a 403: 401 means the device was unlinked on the phone (re-pair: `wa:unpair`, then `wa:pair -- --qr`). 440 means another session took the number: make sure no other gateway or test harness uses it, then `wa:resume`. The gateway log line says which, with the command.
- `otie-number-disconnected` alone: the socket is down and reconnecting with backoff. Check `docker logs otie-gateway` for `reconnecting` lines and the lease (`LEASE LOST` means another process holds it). Restart the gateway container if it doesn't recover within 10 minutes.

#### Gateway or toolhost unhealthy

1. `docker ps`: is the container running, restarting, or OOM-killed (`docker inspect --format '{{.State.OOMKilled}}'`)?
2. `docker logs --tail 200 otie-<service>`. Logs are metadata only.
3. Restart the container. If it doesn't come back, roll back to the previous image tag.
4. Both alarms at once, with the OK emails never arriving: the probe or the server is down. Check the EC2 status checks and `journalctl -u otie-probe`.

#### Box failing to start

Turns failed because the household box wouldn't start (`box_provider`: Boat refused or failed; `box_unhealthy`: the agent didn't answer; `box_error`: the box is in an error state). People get the fallback reply (ADR-0012 "Boat outage").

1. Check Boat's status and the cost cap ([box-manager.md](box-manager.md)).
2. `select outcome->>'errorCode', count(*) from app.turns where status = 'failed' and updated_at > now() - interval '1 hour' group by 1;` (as the migration role) shows which reason dominates.
3. One household only: follow box-manager.md for that box. Many: treat it as a Boat outage.

#### People seeing errors

Someone got "Sorry, something went wrong on my side" (or the signed-out, lost-message or "couldn't finish that" reply) twice or more in an hour. They are probably still trying.

1. Who and why: `select t.user_id, t.outcome->>'errorCode', count(*) from app.turns t where t.status in ('failed', 'no_reply') and t.updated_at > now() - interval '1 hour' group by 1, 2;`
2. `box_*`: see "Box failing to start" and `docker logs -t otie-worker` around the turn's time (`box_start` and `box_stop` lines for their box; OT-049 was a stop during a start). `auth_required`: their plan is signed out, the note already sent a reconnect link. Anything else: the worker log for that turn.
3. File or update the issue (`otie-watch` skill, step 2). P1 if it is every message they send.

#### Stuck turns

A turn never finished, so the person got no answer and no note. Find them with `select id, user_id, status, created_at, updated_at from app.turns where status in ('assembling','dispatched','running') and updated_at < now() - interval '30 minutes' and updated_at >= now() - interval '1 day' order by updated_at desc;` (the probe's window), then the worker log around `created_at`. Look for a crash or restart (`docker ps` uptime), a box stopped under the turn, or a DBOS workflow that never resumed. The probe counts only turns updated in the last day, so an OK email about a day after the alarm can just mean the turn aged out of the count, not that it finished: check that it did. While the alarm is in ALARM, a second stuck turn sends no new email (CloudWatch emails only on a state change), so list every stuck turn with the query above, not just the first, and the daily watch catches any that come later.

#### Migration failed

The wrapper exited non-zero, so the deploy stopped before restarting containers. The old containers still run on the old schema.

1. Read the wrapper's output (the migration error). Drizzle applies a run's pending migrations in one transaction, so a failed run applies none of them.
2. Fix forward in a new migration. Never edit an applied one. Re-run the wrapper; a success publishes 0 and the alarm clears.
3. If the database itself is damaged, follow ADR-0012 "Database corrupted or deleted" (restore from WAL).

#### Gateway memory

Linked-phone sessions have no per-parent limit (ADR-0030 §10), so the gateway's memory grows with them.

1. Compare `OwnWaSessions` with `GatewayMemoryMiB` on the CloudWatch graph. Memory that grows with sessions is expected. Memory that grows without sessions is a leak: restart the gateway in a quiet hour and note it on the board.
2. More than 80 sessions, or more than 12 MiB a session: the server is near its sizing. Raise it: a bigger instance, or a second gateway shard for own-WhatsApp sessions. ADR-0030's "Revisit if" (over 20 MB a session) applies.
3. Raise the gateway container's memory limit only together with the server size; Postgres and the other containers share the 4 GB.
