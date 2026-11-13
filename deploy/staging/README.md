# Staging on one server: runbook

> Status: **Draft** · 2026-10-27 · Owner: Adarsh · The Otie stack on `rift-test-vm` with Docker Compose ([ADR-0012](../../docs/adr/0012-hosting-and-environments.md), "As built"), and the portal on Vercel ([ADR-0031](../../docs/adr/0031-portal-on-vercel.md), [vercel.md](vercel.md)). Checked locally with `local-proof.sh`; not yet run on the server.

**The server:** EC2 `rift-test-vm` in ap-southeast-1. Ubuntu 24.04, 2 vCPU, 8 GB, 80 GB disk. Only 80, 443 and 6432 (PgBouncer, for the portal) are open, and the shell is through SSM Session Manager.

**What runs:**

- Postgres 18 + pgvector in Compose (the host's Postgres 16 is not used)
- vault, gateway, worker and toolhost
- PgBouncer on port 6432: the database endpoint for the portal on Vercel (TLS, `rift_app` only)
- one Boat sandbox per household from the `otie-box-v4-staging` template (`otie-box-v4` plus the tools host and the firewall refresh; `BOX_MODE=boat`), as production will run them ([box-manager.md](../../docs/engineering/box-manager.md))
- Caddy for HTTPS on two hostnames: the vault's forms and the tools host
- the real Otie number through Baileys, or the simulator (`WA_DRIVER=sim`)

**What runs on Vercel:** the portal (`apps/web`) on `STAGING_WEB_HOST` (`app.heyotie.com`) and its shared pages on `STAGING_PAGES_HOST` (`share.heyotie.com`), project `otie-portal`, region `sin1`. Setup: [vercel.md](vercel.md). Its environment: ["The portal on Vercel"](#the-portal-on-vercel).

**Secrets and keys:** secrets come from Parameter Store (`/rift/nonprod/*`), the Boat API key included; envelope keys from KMS. School-portal reads are on (`BROWSER_MODE=boat` in Parameter Store) since 2026-11-09, before the legal check (Adarsh and Shaurya; ADR-0025).

| File                                  | What                                                             |
| ------------------------------------- | ---------------------------------------------------------------- |
| `compose.yml`                         | The stack: services, networks, limits, healthchecks, log groups  |
| `Caddyfile`                           | The two hostnames and what each may reach                        |
| `.env.example`                        | Every variable, grouped, with who supplies it                    |
| `fetch-env.sh`                        | Parameter Store → `/etc/otie/staging.env` (root, 0600)           |
| `gen-keys.sh`                         | One-time: internal keys and database passwords → Parameter Store |
| `kms.md`                              | The four KMS keys and the instance role's policy                 |
| `build-images.sh`, `deploy.sh`        | Build, migrate, up                                               |
| `migrate.mjs`                         | The migrate job (migrations, then the `rift_app` login)          |
| `pgbouncer/`, `pg_hba.conf`           | The database endpoint for the portal, and who may log in where   |
| `db-tls.sh`                           | Its private CA and server certificate → Parameter Store          |
| `vercel.md`, `vercel-env.sh`          | The portal on Vercel: OIDC role, port, project, its environment  |
| `compose.local.yml`, `local-proof.sh` | The same stack on a laptop, checked, then removed                |
| `db-proof.mjs`                        | The proof's database checks, as the portal connects              |

## First-time setup

### On AWS, once (a person with admin rights)

1. **Elastic IP.** Give `rift-test-vm` an Elastic IP, so DNS survives a stop and start.
2. **KMS keys and instance role.** Follow [kms.md](kms.md). It creates the four keys and the instance role's policy, and sets the IMDS hop limit to 2. Containers can't reach the role without that hop limit.
3. **Parameters.** Put every `[Adarsh]` value from [.env.example](.env.example) in Parameter Store as `/rift/nonprod/<NAME>`. Use SecureString for secrets and String for hostnames, numbers and the alert email:

   ```bash
   aws ssm put-parameter --type String --name /rift/nonprod/STAGING_WEB_HOST --value staging.otie.example.com
   ```

   Never put a secret's value on a command line in a shared shell. Use `--value file://<file>` and delete the file afterwards. Then run `deploy/staging/gen-keys.sh` from your machine; it creates the `[gen-keys]` values.

4. **Alarms.** Deploy the alarm stack:

   ```bash
   aws cloudformation deploy --region ap-southeast-1 --stack-name otie-alarms-staging \
     --template-file infra/alarms.yaml --parameter-overrides Environment=staging AlertEmail=<team address>
   ```

   **Confirm the subscription email** AWS sends. This stack also creates the log groups (`/otie/staging/{web,worker,gateway,toolhost,vault}`) that the containers write to, so deploy it before the first `deploy.sh`.

5. **DNS.** Create two A records to the Elastic IP: `STAGING_VAULT_HOST` and `STAGING_TOOLS_HOST`. Caddy gets their certificates from Let's Encrypt on the first request, so port 80 must stay open as well as 443. Boxes on Boat call `STAGING_TOOLS_HOST` from outside AWS; if the server has an IPv6 address, add an AAAA record for that host too (see "Boat", step 4). `STAGING_WEB_HOST` and `STAGING_PAGES_HOST` point at Vercel ([vercel.md](vercel.md), step 5).
6. **The portal on Vercel.** [vercel.md](vercel.md): the Elastic IP check, port 6432, the database certificate (`db-tls.sh --put`, before the first `deploy.sh`: it refuses to run without `DB_TLS_CERT_B64` and `DB_TLS_KEY_B64`), the OIDC role, the project and its environment.

### On Boat, once (a person with the Boat account)

Household boxes run on Boat, one sandbox per household, from the `otie-box-v4-staging` template (step 4; [box-manager.md](../../docs/engineering/box-manager.md), "Building the Boat template"). The portal (sign-in), the worker (turns and the minute sweep) and the gateway (attachments, wake on the first message) all call Boat's API with the same key. The worker reaches each box through Boat's hosted route; boxes call back only the toolhost's `/mcp` on `STAGING_TOOLS_HOST`.

1. **Plan and org.** Use the organization staging bills to (`BOAT_ORG`, sent as `X-Boat-Org`). The $20 plan allows 200 starts a day (12 a minute, 60 an hour) and 100 sandboxes at once; the $100 plan allows 840 starts a day and `xlarge`. Its sandbox time comes back as credit, so `BOX_MONTHLY_BUDGET_USD=20` (the default) keeps compute inside the plan. Every create and every resume counts as a start: a wake on a message, a turn for a stopped box, the sweep's wake of a box stopped for 12 days. If dev uses the same org, the two stacks share the start limit but each counts only its own starts: give staging a lower `BOAT_STARTS_PER_DAY`, or its own seat.
2. **API key.** Create a key in that org with the narrowest scopes that cover sandbox create, get, update, resume, stop, delete, files write, commands and host. Store it as the SecureString `/rift/nonprod/BOAT_API_KEY`, with `--value file://…` (above). Put `BOAT_ORG`, `BOAT_TEMPLATE=otie-box-v4-staging` and `BOAT_STARTS_PER_DAY` (the plan's figure) in as Strings. `deploy.sh` refuses to run without the key, the org and the template. The key needs no KMS key of its own: like the other SecureStrings, it is under `aws/ssm` (kms.md).
3. **Confirm the template exists in the org**, and check the day's starts. The key goes in a curl config file, never on a command line:

   ```bash
   read -rsp 'Boat key: ' k; echo
   (umask 077; printf 'header = "authorization: Bearer %s"\nheader = "x-boat-org: %s"\n' "$k" '<BOAT_ORG>' > /tmp/boat.cfg); unset k
   curl -fsS -K /tmp/boat.cfg https://boat.dev/api/v1/named-snapshots/otie-box-v4-staging   # "status": "ready"
   curl -fsS -K /tmp/boat.cfg https://boat.dev/api/v1/limits                                # starts.day.remaining
   rm -f /tmp/boat.cfg
   ```

   A 404 means the template was saved in another account or org (the builds so far were on the trial account). Build or save it in this org first.

4. **Let boxes reach the tools host: the `otie-box-v4-staging` template.** **Without this step every tool call from a staging box fails**, so Otie can't reply. Inside each box a firewall lets the CLIs reach only the hosts in `/etc/rift/egress-hosts`. That file comes from the template, and `otie-box-v4` lists only the 9 Claude and OpenAI hosts. The provider adds no host when it creates a box. It puts the template's list back only when a Boat restore lost it, from `BOAT_EGRESS_HOSTS` (set from `STAGING_TOOLS_HOST` in `compose.yml` and `vercel-env.sh`; ADR-0016, OT-056). So staging gets its own template, `otie-box-v4-staging`: `otie-box-v4` with `STAGING_TOOLS_HOST` appended to that file and the firewall refresh installed (below). `otie-box-v4` itself is not changed, so dev's boxes don't get the staging host.

   **Status (2026-10-28): built.** Both `otie-box-v4` and `otie-box-v4-staging` are in the paid Boat account (the $20 plan since 2026-10-28), saved from one build sandbox, and a box from `otie-box-v4-staging` passed the checks in step 4 below (box-manager.md, "Current template"). On 2026-10-27 the account was still on the trial, which refuses every save with `403 trial_saved_snapshots_not_allowed`. To rebuild: run `bootstrap.sh` in one build sandbox, save `otie-box-v4`, then do step 2 below in the same sandbox and save `otie-box-v4-staging`. That costs 1 start, plus 1 per check sandbox. Where a sandbox from `otie-box-v4` exists, the recipe below works too. It takes 2 starts, and `GET /limits` (free) shows how many are left:
   1. Create a sandbox from the template: `POST /sandboxes {"from": "otie-box-v4", "type": "small", "ttlSeconds": 3600, "noEnv": true, "monitoring": false}` with an `Idempotency-Key`.
   2. Append the host and install the firewall refresh: `echo <STAGING_TOOLS_HOST> | sudo tee -a /etc/rift/egress-hosts`, then copy `apps/box/deploy/boat/install-firewall.sh` to `/tmp` (`PUT /sandboxes/{id}/files`) and run `sudo bash /tmp/install-firewall.sh && rm /tmp/install-firewall.sh && cat /etc/rift/egress-hosts`. `otie-box-v4`'s timer never re-runs the firewall (below); the installer replaces the script and the units and keeps the hosts. Run nothing else in it. `rift-box` doesn't start without `/etc/rift/box.env`, so no token, member user or workspace data gets into the image. `otie-box-v4` has none of these: its file tree (`GET /snapshots/{snapshotId}/tree`) has no `/etc/rift/box.env`, an empty `workspace` and only skeleton files in `/var/lib/rift`.
   3. Save it: `POST /named-snapshots {"sandboxId": "<id>", "name": "otie-box-v4-staging"}`, then poll `GET /named-snapshots/otie-box-v4-staging` until `ready`. Delete the sandbox (`DELETE` with `X-Ascii-Confirm-Delete: <id>`).
   4. Check from a second sandbox made from `otie-box-v4-staging`, then delete it:
      - `/etc/rift/egress-hosts` has the 9 provider hosts and the tools host.
      - `systemctl is-active rift-firewall rift-firewall.timer` answers `active` twice, and `systemctl show rift-firewall.timer -p Triggers` names `rift-firewall-refresh.service`.
      - As `rift`, the providers still answer: `sudo -u rift curl -sS -o /dev/null -w '%{http_code}' https://api.anthropic.com` and the same for `https://api.openai.com`.
      - IPv4 egress: `curl -4 -sS -o /dev/null -w '%{http_code}' https://api.anthropic.com`. The staging server has IPv4 only.
      - As `rift`, `curl -4 -so /dev/null -w '%{http_code}' -X POST https://<STAGING_TOOLS_HOST>/mcp` answers `401`.

   **IPv4 on Boat (checked live 2026-10-27, in a `small` build sandbox from `bootstrap.sh`, with the tools host appended as in step 2).** A Boat guest has both IPv4 egress (NAT behind `192.168.122.1`) and IPv6 egress, and its DNS has no NAT64. An A-only host such as the tools host resolves to its IPv4 address, plus a v4-mapped `::ffff:` address that `getent ahostsv6` makes up. `curl -6` to it fails with "Could not resolve host", which is harmless because `-4` works. The firewall now skips those `::ffff:` addresses. No AAAA record is needed. Results:
   - As `rift`: `-4 POST /mcp` answered `401`; `api.anthropic.com` answered over both families (`404` at `/`), and `api.openai.com` did too (`421`); `example.com` was refused over both.
   - The installer and the refresh exited 0, and the agent's `/health` reported both pinned CLIs.
   - The timer's first refresh ran 10 minutes after boot by itself.
   - Found there: the installer's `systemctl start rift-firewall.service` does nothing on a box where the boot unit is already active, so an appended host got its rule only at the next refresh. The installer now also starts `rift-firewall-refresh.service`.

   Rebuilding with `apps/box/deploy/boat/bootstrap.sh` (box-manager.md, "Building the Boat template", step 4: the host written first) gives the same result and is the fallback.

   **Before the tools host has DNS.** The firewall resolves each host with `getent` when it runs. A host that doesn't resolve gets no rule and is skipped (or keeps the addresses it had); the script still exits 0, so `rift-firewall` and `rift-box` (which `Requires=` it) start as usual. It runs at every boot (`rift-firewall`) and every 10 minutes (`rift-firewall-refresh`, from `rift-firewall.timer`), so a box picks the host up within 10 minutes of DNS existing, or at its next wake. Each run swaps the whole chain in with one `iptables-restore --noflush` commit, so a box never sits without the final REJECT or with an allowed host's rule missing while it refreshes. In `otie-box-v4` the timer pointed at the boot unit, which stays active (`RemainAfterExit=yes`), so it never re-ran (`systemd.timer(5)`); that is why step 2 runs the installer. The installer applies the list straight away (it starts `rift-firewall-refresh` as its last step).

   Checked on 2026-10-27 in an Ubuntu 24.04 container under systemd, with `iptables-nft` and again with `iptables-legacy`, and `tools.heyotie.com` unresolvable:
   - The installer and the boot unit exited 0 with the 22 provider rules and none for the tools host.
   - Two refreshes by hand ran and exited 0, and the boot unit stayed active.
   - After an `/etc/hosts` entry for the tools host, the timer (set to 5 s for the test) ran the refresh again, and the host got its rule.
   - With the entry removed, the next refresh kept that rule.
   - Reading the chain 3,000 times during 40 refreshes found no read without the REJECT rule or with a rule missing. The old flush-and-append script, under the same probe, left the chain without its REJECT rule in about 2,850 of 3,000 reads.
   - Running the installer over an `otie-box-v4`-style install switched the timer to `rift-firewall-refresh.service` without duplicating hosts.

   Production needs the same step for its own tools host.

### On the server, once (SSM session, `sudo -i`)

```bash
# Docker's Compose plugin (2.24 or newer) and the tools the scripts use.
docker compose version || apt-get install -y docker-compose-plugin   # from Docker's apt repository
apt-get install -y git python3 unzip
# AWS CLI v2 (aarch64 on Graviton instances: awscli-exe-linux-aarch64.zip).
curl -fsSLo /tmp/awscliv2.zip https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip
unzip -q /tmp/awscliv2.zip -d /tmp && /tmp/aws/install && aws --version
aws sts get-caller-identity          # the instance role
# The host's Postgres 16 is not used (the migrations need 18 with uuidv7): stop it, free its memory.
systemctl disable --now postgresql
# 2 GB of swap as a backstop under the memory limits (ADR-0012).
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
# The checkout (read access to the repository: a deploy key or a fine-grained token).
mkdir -p /opt/otie && git clone -b launch <repository url> /opt/otie/rift-app
```

**The probe** ([ops-runbook.md](../../docs/engineering/ops-runbook.md#set-up-once-needs-a-person-with-aws-access), step 5). It feeds the gateway and toolhost health alarms:

```bash
ln -s /opt/otie/rift-app/infra /opt/otie/infra
useradd --system --no-create-home --shell /usr/sbin/nologin -G docker otie-probe
mkdir -p /etc/otie && echo OTIE_ENV=staging > /etc/otie/probe.env
cp /opt/otie/infra/probe/otie-probe.{service,timer} /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now otie-probe.timer
journalctl -u otie-probe -n 20
```

The container names it expects are `otie-gateway`, `otie-toolhost` and `otie-postgres`. They are set in `compose.yml`.

**Backups.** A nightly `pg_dump` of `otie-postgres` to the private backup bucket (30-day expiry), at 02:30 Singapore time. It reports `BackupFailed` to `Otie/staging`. The old Postgres 16's own `rift-pg-backup` cron is separate; leave it alone.

Set `OTIE_BACKUP_BUCKET` to the backup bucket's name first (S3 console, or `aws s3 ls`); it stays out of the repository.

```bash
chmod 755 /opt/otie/infra/scripts/pg-backup.sh
printf '%s\n' 'PATH=/usr/local/bin:/usr/bin:/bin' 'OTIE_ENV=staging' "OTIE_BACKUP_BUCKET=${OTIE_BACKUP_BUCKET:?set it to the backup bucket name}" \
  '30 18 * * * root /opt/otie/infra/scripts/pg-backup.sh >> /var/log/otie-pg-backup.log 2>&1' \
  > /etc/cron.d/otie-pg-backup
```

Restore into a running stack: `aws s3 cp s3://<bucket>/<key> - | docker exec -i otie-postgres pg_restore -U rift -d rift --clean --if-exists`.

**Database port limit.** PgBouncer's port 6432 is open to the internet for the portal on Vercel (ADR-0031). A firewall rule drops new connections from one address above 60 a minute (burst 120), so one source can't use up PgBouncer's client slots:

```bash
chmod 755 /opt/otie/rift-app/deploy/staging/db-ratelimit.sh
cp /opt/otie/rift-app/deploy/staging/otie-db-ratelimit.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now otie-db-ratelimit.service
iptables -S DOCKER-USER | grep otie-db-ratelimit
```

**Start on boot.** Nothing to install: every service has `restart: unless-stopped`, so Docker brings the stack back after a reboot or a stop and start (`systemctl is-enabled docker` should say `enabled`). A stack stopped with `dc stop` stays stopped.

### First deploy

```bash
cd /opt/otie/rift-app && sudo deploy/staging/deploy.sh
```

The first build takes a few minutes on 2 vCPUs. No box image is built here: boxes come from the Boat template. Later builds reuse Docker's cache.

## Link the Otie WhatsApp number (once, with the phone in hand)

The gateway starts unpaired and waits (`whatsapp: not paired yet` in its log). Pair it with a code, inside the running gateway, which already has the database and the KMS key:

```bash
sudo docker exec -it otie-gateway node dist/wa-pair.js --code +<the Otie number, E.164>
```

On the Otie phone, go to WhatsApp > Settings > Linked devices > Link a device > **Link with phone number instead**, and type the 8-character code it prints. `wa-pair` saves the encrypted credentials and exits, and the gateway connects within about 5 seconds. Check with:

```bash
sudo docker exec otie-gateway node -e "fetch('http://127.0.0.1:4600/health').then(r=>r.text()).then(console.log)"
```

The output should show `"paired":true,"connected":true`.

Until the number is paired, the gateway is healthy but not connected (`"paired":false,"connected":false`; checked locally), so the `otie-staging-otie-number-disconnected` alarm fires. Pair right after the first deploy.

- **Who can message Otie.** Anyone with `WA_OPEN=1`, otherwise only the numbers in `WA_ALLOWED_SENDERS`. Change the parameter, then redeploy.
- **Groups.** Off: Otie leaves any group it is added to. `WA_GROUPS=1` in Parameter Store, then redeploy, turns them on (ADR-0002 §7).
- **Unlink.** `node dist/wa-unpair.js`. **Resume after a halt.** `node dist/wa-resume.js`, through the same `docker exec`.
- Both refuse while a connected gateway holds the number: `docker stop otie-gateway` first, then use `docker compose run --rm --no-deps gateway node dist/wa-unpair.js`.

More detail in [whatsapp-live.md](../../docs/engineering/whatsapp-live.md) and the ops runbook's "Otie number" sections.

**Simulator instead.** One command switches staging, from your machine, and back:

```bash
AWS=aws-otie VERCEL="vercel-otie --scope <team>" deploy/staging/whatsapp-mode.sh sim       # or: whatsapp, status
```

`sim` sets `WA_DRIVER=sim`, the `+99900000000` `RIFT_WHATSAPP_NUMBER` and `RIFT_WA_SIM_URL=http://localhost:4800` in Parameter Store and on Vercel, keeps the real number in `/rift/nonprod/WA_REAL_NUMBER`, then redeploys the server and the portal. `whatsapp` puts the real number back, removes the simulator URL and redeploys; it refuses without `WA_ALLOWED_SENDERS`. `deploy.sh` adds the `sim` profile on the simulator and removes its container otherwise; the simulator's chats stay in its volume, and the real number's pairing stays in the database. The simulator listens on the server's loopback only. Reach it with an SSM port forward (the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html)):

```bash
aws ssm start-session --target <instance id> --document-name AWS-StartPortForwardingSession \
  --parameters portNumber=4800,localPortNumber=4800
```

Then open http://localhost:4800, or http://localhost:4800/?view=phone for the phone app's look in a phone frame (demos and recordings).

## Day to day

Run everything from `/opt/otie/rift-app` as root. Set up this helper once per shell:

```bash
dc() { docker compose -f deploy/staging/compose.yml --env-file /etc/otie/staging.env --env-file /etc/otie/deployed.env "$@"; }
```

- **Deploy.** `git pull && deploy/staging/deploy.sh`. It is safe to run again. It fetches the env file, refuses development settings, builds images tagged with the commit and runs migrations through `infra/scripts/migrate.sh`. Then it brings the stack up on the new tag and waits for every healthcheck. If a migration fails, nothing restarts (ops runbook, "Migration failed").
- **A changed secret.** Put it in Parameter Store, then run `deploy/staging/deploy.sh --skip-build`. The env file is fetched again and containers whose environment changed are recreated.
- **Status.** `dc ps`, plus `docker stats --no-stream` for memory.
- **Logs.** Four groups in CloudWatch Logs: `/otie/staging/{worker,gateway,toolhost,vault}`; the portal's are in Vercel (Project → Logs), and `/otie/staging/web` stays empty. Locally, `docker logs --tail 200 otie-gateway` works too (Docker's dual logging). Postgres, PgBouncer, Caddy and the simulator log only locally (`docker logs otie-pgbouncer`: logins with client address and TLS version). Logs are metadata only (ADR-0013).
- **Database shell.** `docker exec -it otie-postgres psql -U rift -d rift`. Postgres is never published, not even on the server's loopback. PgBouncer on 6432 lets in only `rift_app`, over TLS ([vercel.md](vercel.md), step 3, has the `psql` line).
- **Rollback.** Return to the tag before the last deploy. The images are still on the server, so nothing is rebuilt. Migrations are expand → contract, so the older code still runs on the newer schema:

  ```bash
  sudo OTIE_TAG=$(sed -n 's/^OTIE_PREVIOUS_TAG=//p' /etc/otie/deployed.env) deploy/staging/deploy.sh --skip-build
  ```

  Keep at least the last two tags when you prune images.

- **Stop the stack.** `dc stop`. To remove the containers, use `dc down`. Never use `down -v` on the server: it deletes the database. The households' boxes on Boat would be left behind without their rows, until deleted by hand (Boat deletes a stopped sandbox's disk after 14 days).
- **Boxes.** Looking up, stopping and deleting a household's box, the warm window and the monthly spend: [box-manager.md](../../docs/engineering/box-manager.md), "Operating". Each start logs a `box_start` line and each stop a `box_stop` line in `/otie/staging/worker` (or `gateway`, for wakes).
- **Rotate a key.** Delete the parameter, rerun `gen-keys.sh`, then redeploy with `--skip-build`. If the portal reads it too (the table below), rerun `vercel-env.sh` and redeploy the portal right after. Rotating `CODE_HASH_KEY` voids open invites and link codes. Rotating `WEB_COOKIE_KEY` signs everyone out of an OAuth step in progress. Never paste `docker compose config` output anywhere: it prints the secrets.

## OAuth redirect URLs to register

From the portal's callback routes (`apps/web/app/api/oauth/*/callback`), with `PUBLIC_URL=https://<STAGING_WEB_HOST>`:

| Provider  | Where                                                                              | Redirect URI                                              |
| --------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Google    | Cloud Console > APIs & Services > Credentials > OAuth client (Web application)     | `https://<STAGING_WEB_HOST>/api/oauth/google/callback`    |
| Microsoft | Entra admin center > App registrations > (any account type) > Authentication > Web | `https://<STAGING_WEB_HOST>/api/oauth/microsoft/callback` |

Use staging-only clients, never the production ones. Apps connect through Composio. Its managed auth configs are allowed outside production (ADR-0019), and Composio returns people to `https://<STAGING_WEB_HOST>/api/apps/callback`. Nothing needs registering for that with Google or Microsoft.

## Resend (email)

1. In Resend, add the sending domain, e.g. `staging.otie.example.com`. Add the DNS records Resend shows for it to the zone:
   - the DKIM `TXT` at `resend._domainkey.<domain>`
   - the `MX` and SPF `TXT` on its `send.` subdomain

   Add a DMARC `TXT` at `_dmarc.<domain>` too (`v=DMARC1; p=none;` to start). Wait for "Verified".

2. Create an API key with sending access for that domain only, and store it as `RESEND_API_KEY`. Set `EMAIL_FROM` to an address on the domain.
3. Add a webhook to `https://<STAGING_WEB_HOST>/api/webhooks/resend` for bounces and complaints. Store its signing secret as `RESEND_WEBHOOK_SECRET`; without it, the route answers 404.

## Debugging one account

Read-only access for looking into a reported problem (logs, metrics, alarms and fixed metadata queries for one account, no message content) is described in [infra/debug/README.md](../../infra/debug/README.md).

## The portal on Vercel

The portal's environment in the Vercel project `otie-portal`, Production only (vercel.md, step 4: previews get no role and no database). `deploy/staging/vercel-env.sh` sets all of it from the sources below; values never go in the repository. **Build** marks the ones `next build` also reads (CSP, redirects): change them with a new deployment.

| Variable                                                                                                       | Value or source                                                                                      | What for                                                                                      |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                 | `postgres://rift_app:<RIFT_APP_DB_PASSWORD>@<server IP>:6432/rift` (SSM password and `DB_PUBLIC_IP`) | Every query, as `rift_app` through PgBouncer (row-level security, transaction pooling)        |
| `DBOS_DATABASE_URL`                                                                                            | the same URL                                                                                         | Enqueueing a turn after an app is connected from chat; `rift_app` has only the enqueue grants |
| `DATABASE_CA_PEM`                                                                                              | `ca.crt` from `db-tls.sh` (not secret)                                                               | TLS with verify-full against the private CA, by IP                                            |
| `AWS_ROLE_ARN`                                                                                                 | `otie-portal-vercel`'s ARN (vercel.md, step 4)                                                       | KMS through Vercel OIDC; no static AWS key                                                    |
| `AWS_REGION`                                                                                                   | `ap-southeast-1` (SSM `AWS_REGION`, default)                                                         | Pins AWS calls to the keys' region (the key ARNs also carry it)                               |
| `BOX_SECRET_KMS_KEY_ID`, `SCHOOL_FEED_KMS_KEY_ID`                                                              | SSM (kms.md)                                                                                         | Box secrets; school calendar links. The portal's only two keys                                |
| `RIFT_ENV`                                                                                                     | `staging` (SSM `OTIE_ENV`, default)                                                                  | As on the server (Security trade-offs, 6)                                                     |
| `PUBLIC_URL` (build)                                                                                           | `https://` + SSM `STAGING_WEB_HOST` (`https://app.heyotie.com`)                                      | Its own origin: OAuth redirects, cookies, links                                               |
| `PAGE_BASE_URL` (build)                                                                                        | `https://` + SSM `STAGING_PAGES_HOST` (`https://share.heyotie.com`)                                  | The shared-pages host's rules (`next.config.ts`)                                              |
| `VAULT_PUBLIC_URL` (build)                                                                                     | `https://` + SSM `STAGING_VAULT_HOST` (`https://vault.heyotie.com`)                                  | The Vault forms' origin, in the CSP `form-action`                                             |
| `TOOLHOST_URL`                                                                                                 | `https://` + SSM `STAGING_TOOLS_HOST` (`https://tools.heyotie.com`)                                  | Approvals, Undo and Family Week actions, `POST /portal`                                       |
| `TRUSTED_IP_HEADER`                                                                                            | `x-real-ip`                                                                                          | The client address Vercel sets (it overwrites `X-Forwarded-For`), for rate limits             |
| `CODE_HASH_KEY`, `WEB_COOKIE_KEY`, `EMAIL_LINK_KEY`, `CONNECT_LINK_KEY`, `PORTAL_ACTION_KEY`, `VAULT_FORM_KEY` | SSM (gen-keys)                                                                                       | The same values as the server's services                                                      |
| `RIFT_WHATSAPP_NUMBER`                                                                                         | SSM                                                                                                  | Otie's number in links                                                                        |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`                   | SSM                                                                                                  | Sign-in ("OAuth redirect URLs to register")                                                   |
| `COMPOSIO_API_KEY`, `COMPOSIO_AUTH_CONFIG_*`                                                                   | SSM                                                                                                  | Apps (ADR-0019)                                                                               |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `EMAIL_FROM`                                                        | SSM                                                                                                  | Email ("Resend")                                                                              |
| `BOX_MODE`                                                                                                     | `boat`                                                                                               | Sign-in starts in the household's box                                                         |
| `BOAT_API_KEY`, `BOAT_ORG`, `BOAT_TEMPLATE`, other `BOAT_*` and `BOX_*` settings                               | SSM (the optional ones when set)                                                                     | The same box settings as the worker and gateway                                               |
| `OWN_WA_READ`, `RIFT_WA_SIM_URL`                                                                               | SSM, when set                                                                                        | The ADR-0030 switch; simulator links (sim only)                                               |

Not needed on Vercel: `NODE_ENV` (Vercel sets it), `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (one build serves every instance), `NEXT_OUTPUT`, and anything for the WhatsApp or vault keys.

## Local proof

`deploy/staging/local-proof.sh` runs this exact `compose.yml` on a laptop and checks it. Boat can't be reached from there, so boxes stay `BOX_MODE=boat` with a fake key and `BOAT_API_BASE` on a closed port. It:

- builds every image, runs Postgres and the migrate job through `infra/scripts/migrate.sh` (not reported), then brings everything up and waits for each healthcheck
- checks through Caddy that HTTP redirects to HTTPS and the vault host serves only its two form posts
- checks the tools host:
  - `/mcp` reaches the toolhost: 401 without a token or with a forged one, 200 for an MCP `initialize` with a turn token signed by the worker
  - `/portal` reaches the toolhost: 401 without a token or with a forged one, 200 for a portal-action token signed as the portal signs one; `GET` or a query string answer 404
  - everything else answers 404 from Caddy, a valid service token on `/jobs` included
  - bodies over 256 KB answer 413
- checks the database endpoint from a container outside the compose networks, through PgBouncer's published port, as the portal connects (`db-proof.mjs`), with PgBouncer at **one** Postgres connection so every client shares one session:
  - `rift_app` with TLS verified against the CA, by IP; another CA, a name not in the certificate, and no TLS are refused
  - `rift` (with its real password), and any database but `rift`, are refused
  - row-level security: a user's row is visible inside their transaction, and the next client on the same server connection has no `app.user_id` and sees nothing
  - a DBOS enqueue of a turn as `rift_app` (our pool, as `apps/web/lib/turns.ts`), deduplicated, on the real queue (the worker ends it: no such conversation); another workflow, another queue and stray inputs are refused by RLS; `rift_app` can't read workflow inputs or outputs, or change a status
- checks that the worker hands boxes the public `/mcp` and reaches `/jobs` on the internal network
- in the worker and the gateway, parses the box settings and has the Boat provider read a sandbox from a stub Boat API: the key and `X-Boat-Org` arrive, and the template and start limit are the env file's
- waits a minute of sweeps with Boat unreachable, and checks that nothing restarted
- reads the gateway's `/health` and dry-runs the probe
- removes everything, volumes included

The override `compose.local.yml` makes these changes for the laptop:

- the simulator instead of WhatsApp
- `vault.otie.localhost` and `tools.otie.localhost` on Caddy's internal CA, PgBouncer on `127.0.0.1:6432` with a throwaway CA
- local logs and dev keys instead of CloudWatch and KMS

**The portal against the proof stack.** It is not in the stack. Run it from the checkout against a kept stack (`OTIE_KEEP=1`; the env file's path is in the last line it prints): `DATABASE_URL=postgres://rift_app:<RIFT_APP_DB_PASSWORD>@127.0.0.1:6432/rift`, `DATABASE_CA_PEM` from the proof's `tls/ca.crt`, the same keys as the env file, `TOOLHOST_URL=https://tools.otie.localhost` with `NODE_EXTRA_CA_CERTS` set to Caddy's local root, then `pnpm --filter @rift/web dev`. Day-to-day portal work uses `pnpm dev:up` instead.

What it can't show: a real box on Boat, a turn, a box calling the tools host through its firewall (Boat, step 4), Let's Encrypt, and Vercel itself (OIDC, the build, the domains: vercel.md, step 7).

## Security trade-offs

Each of these is a deliberate staging choice. Read them before inviting testers.

1. **Households are isolated on Boat.** Each household's box is its own Boat sandbox, a separate VM, as in production (ADR-0016 §6a). Inside it, each member's CLI runs as their own Unix user (ADR-0026, `otie-box-v4`), and a firewall limits the CLIs to the template's egress hosts. The services' environment, the database and the instance role are not reachable from a box. What a box can reach back is `/mcp` on the tools host, with a turn token for one member's turn.
2. **The toolhost is on the public internet** (ADR-0016: "reached over the public internet … with turn-token auth on every call"). Two paths are exposed:
   - `/mcp`, where every call needs a turn token: HS256 with `TURN_TOKEN_KEY`, 10 minutes, naming one member, one turn and its scope. Anyone with `TURN_TOKEN_KEY` can act as any member, so it never leaves Parameter Store and the worker and toolhost.
   - `POST /portal`, for the portal on Vercel (ADR-0031): a portal-action token, HMAC with `PORTAL_ACTION_KEY`, valid 60 seconds, naming one member and one approval, execution or Family Week item. It can only answer, undo or change what that member could in the portal. A token seen in transit (TLS makes that unlikely) could be replayed within its minute. `PORTAL_ACTION_KEY` lives in Parameter Store, the toolhost and the Vercel project.

   The toolhost applies RLS and the action policy (ADR-0010) to every call. `/jobs` and `/health` answer 404 there.

3. **One instance role for every container.** With the IMDS hop limit at 2, any container can get the role's credentials. Those allow KMS on all four keys, reading every `/rift/nonprod` parameter (the Boat key included), and writing metrics and logs. ADR-0012 wants only the vault container to hold the vault key; that needs per-task roles (the ECS layout). Boxes no longer run on this server, so a prompt-injected turn can't reach the role.
4. **Caddy on 80/443 instead of Cloudflare Tunnel** (ADR-0012's v1 edge). The server has open inbound ports, and there is no WAF in front of the vault form or the tools host (the portal is behind Vercel's edge). The vault host serves only `POST /logins` and `POST /checks/code` (16 KB bodies), the tools host only `/mcp` (256 KB bodies) and `POST /portal` (no body). Anything else on them answers 404.
5. **One Boat key for the whole stack.** The portal, worker and gateway hold the same key, which can create, read, stop and delete every sandbox in the org, and run commands in them. Give it the narrowest scopes Boat offers (Boat, step 2), and keep staging's org or seat apart from production's.
6. **`RIFT_ENV` is `staging`, not `production`.** The code's production-only guards are off because staging uses Composio-managed auth configs, which production refuses (ADR-0019):
   - KMS is required
   - dev shortcuts are refused
   - Composio-managed auth is refused

   `deploy.sh` replaces the first two. It refuses any `RIFT_DEV_*`, `*_DEV_KEY`, `TOOLHOST_DEV_*`, `BROWSER_DEV_ORIGINS`, `WORKER_DEV_PROVIDER`, `EMAIL_DEV_OUTBOX_DIR`, `BOAT_API_BASE` or `RIFT_ENV`, and requires the four KMS keys and the Boat key, org and template. All images run with `NODE_ENV=production`, so fake Google and Microsoft sign-in are off unless asked for, and asking is refused.

7. **Parents' own WhatsApp reads are on by default** (ADR-0030). Testers can link their personal WhatsApp to this gateway, and ADR-0030 lists the ban risk for those accounts. To keep it off on staging, set `OWN_WA_READ=0` in Parameter Store.
8. **The database is reachable from the internet** (ADR-0031). Vercel's functions have no fixed addresses on our plan, so PgBouncer's port 6432 is open to everyone. What protects it:
   - TLS is required (PgBouncer refuses plain connections), and the portal checks the server against our private CA and its IP (verify-full), so it can't be sent to an impostor.
   - Only `rift_app` may log in, only to `rift`, with SCRAM and a 64-character random password: PgBouncer's HBA refuses every other user before asking for a password, and Postgres's `pg_hba.conf` refuses everything else from PgBouncer's address too. The superuser `rift` (migrations, DBOS) logs in only on the compose network.
   - `rift_app` has no BYPASSRLS: every row it reads or writes passes row-level security, set per transaction (safe with transaction pooling; checked by the local proof). In DBOS's tables it has only what the portal's enqueue needs (`grantTurnEnqueue`), and RLS there limits it to queueing a `conversationTurn` on `turns`: any holder of the password can queue a turn for a conversation they name, nothing else, and can never read workflow inputs or outputs.
   - At most `PGB_POOL_SIZE` (10) Postgres connections for all outside clients together, 200 client connections, a 15-second wait for a connection and a 60-second cap on an idle open transaction: a flood of functions, or of strangers, can't exhaust Postgres's 100 connections or its memory.

   What it does not stop: anyone can reach the port and try passwords, or hold TLS handshakes open. The password can't be guessed; the client-connection cap bounds the rest. Anyone who gets `RIFT_APP_DB_PASSWORD` (Parameter Store, the server, the Vercel project) can read and write as any user whose id they know, because `rift_app` trusts the `app.user_id` it is given, as every service does. Later: restrict the security group to Vercel's addresses if we buy Vercel's static IPs, or move the database behind a private link.

9. **School-portal reads** (ADR-0025) are on since 2026-11-09, before the legal check (Adarsh and Shaurya). `BROWSER_MODE=boat` in Parameter Store turns them on for the worker and the toolhost, with `BROWSER_BOAT_TEMPLATE` (the same template as bookings, `otie-browser-v3` since 2026-11-10). The browser runner in its Boat VM calls the vault's `/fill` and `/check-code` with a task token the worker signs for one read (`VAULT_TASK_KEY`), so Caddy serves those two paths on the vault host and the worker's `VAULT_URL` is that public host. Unset `BROWSER_MODE` (or `off`) turns reads off again on the next deploy.
10. **Otie's browser for bookings** (ADR-0033) is a separate switch, on the toolhost only: `BROWSE_MODE=boat` and `BROWSER_BOAT_TEMPLATE=otie-browser-v3` in Parameter Store (`v3`, built 2026-11-10 from `launch` at `16f36eb`, adds the #16 check-reload fix; `v2` is kept until nothing uses it) (`/rift/nonprod/`), then deploy. The template needs the runner with browse sessions and the `--web` egress mode ([box-manager.md](../../docs/engineering/box-manager.md#browser-vm-template-otie-browser-v1-adr-0025), `--smoke` checks both). Unset, the browser tools tell Otie to send the link instead. The VMs never get a Rift secret: they reach public http(s) only, the toolhost reaches them through Boat's route, and each counts against Boat's daily starts (`BROWSE_DAILY_LIMIT` per family, default 20). School-portal reads are a separate switch (`BROWSER_MODE`, item 9); `BROWSE_MODE` doesn't affect them.
11. **Browser auto mode** (ADR-0036) is off: `BROWSER_AUTO` unset or `0`, and every gated browser step shows its card. `BROWSER_AUTO=1` lets the toolhost ask a small model on the person's own plan, in their box (`POST /review`), whether a gated step may run without a card. It needs the box settings on the toolhost too (add `<<: *box-env` to its `environment` in `compose.yml`), because the toolhost then reaches people's boxes through the box manager. Without them it fails at start. Leave it off until ADR-0036's follow-up 5 evals pass, and check the reviewer CLIs on the pinned versions first (ADR-0036, "As built: the box's `/review`").
