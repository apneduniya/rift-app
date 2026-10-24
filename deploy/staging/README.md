# Staging on one server: runbook

> Status: **Draft** · 2026-10-24 · Owner: Adarsh · The whole Otie stack on `rift-test-vm` with Docker Compose ([ADR-0012](../../docs/adr/0012-hosting-and-environments.md), "As built"). Checked locally with `local-proof.sh`; not yet run on the server.

**The server:** EC2 `rift-test-vm` in ap-southeast-1. Ubuntu 24.04, 2 vCPU, 8 GB, 80 GB disk. Only 80 and 443 are open, and the shell is through SSM Session Manager.

**What runs:**

- Postgres 18 + pgvector in Compose (the host's Postgres 16 is not used)
- the portal, vault, gateway, worker and toolhost
- one box agent per household as a local process (`BOX_MODE=local`)
- Caddy for HTTPS on three hostnames
- the real Otie number through Baileys, or the simulator (`WA_DRIVER=sim`)

**Secrets and keys:** secrets come from Parameter Store (`/rift/nonprod/*`); envelope keys from KMS. School-portal reads stay off (`BROWSER_MODE=off`): no real portals before the legal check (ADR-0025).

| File                                  | What                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `compose.yml`                         | The stack: services, networks, limits, healthchecks, log groups                |
| `Caddyfile`                           | The three hostnames and what each may reach                                    |
| `boxes.Dockerfile`                    | Puts the box runtime under the portal, worker and gateway images (local boxes) |
| `.env.example`                        | Every variable, grouped, with who supplies it                                  |
| `fetch-env.sh`                        | Parameter Store → `/etc/otie/staging.env` (root, 0600)                         |
| `gen-keys.sh`                         | One-time: internal keys and database passwords → Parameter Store               |
| `kms.md`                              | The four KMS keys and the instance role's policy                               |
| `build-images.sh`, `deploy.sh`        | Build, migrate, up                                                             |
| `migrate.mjs`                         | The migrate job (migrations, then the `rift_app` login)                        |
| `otie-staging.service`                | Boot unit: `docker compose up -d` on the last deployed tag                     |
| `compose.local.yml`, `local-proof.sh` | The same stack on a laptop, checked, then removed                              |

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

5. **DNS.** Create three A records to the Elastic IP: `STAGING_WEB_HOST`, `STAGING_VAULT_HOST` and `STAGING_PAGES_HOST`. Caddy gets their certificates from Let's Encrypt on the first request, so port 80 must stay open as well as 443.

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

**Start on boot.** Install the unit that brings the stack back after a reboot or a stop and start:

```bash
cp /opt/otie/rift-app/deploy/staging/otie-staging.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable otie-staging
```

It is needed because web, worker and gateway live in `boxhost`'s namespaces. When `boxhost` stops, they stop with it, and Docker's restart policy cannot bring them back on its own: their restart fails with "cannot join network namespace of a non running container". This was checked locally with `docker restart otie-boxhost`. The unit runs `docker compose up -d` on the last deployed tag. If you restart `boxhost` by hand, run `systemctl restart otie-staging` afterwards.

### First deploy

```bash
cd /opt/otie/rift-app && sudo deploy/staging/deploy.sh
```

The first build takes a while on 2 vCPUs: the box image compiles whisper.cpp and downloads its models. Later builds reuse Docker's cache.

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

- **Who can message Otie.** Only the numbers in `WA_ALLOWED_SENDERS`. Change the parameter, then redeploy.
- **Unlink.** `node dist/wa-unpair.js`. **Resume after a halt.** `node dist/wa-resume.js`, through the same `docker exec`.
- Both refuse while a connected gateway holds the number: `docker stop otie-gateway` first, then use `docker compose run --rm --no-deps gateway node dist/wa-unpair.js`.

More detail in [whatsapp-live.md](../../docs/engineering/whatsapp-live.md) and the ops runbook's "Otie number" sections.

**Simulator instead.** Set `WA_DRIVER=sim` and a `+999…` `RIFT_WHATSAPP_NUMBER` in Parameter Store, plus `RIFT_WA_SIM_URL=http://localhost:4800`, then redeploy. `deploy.sh` adds the `sim` profile. The simulator listens on the server's loopback only. Reach it with an SSM port forward:

```bash
aws ssm start-session --target <instance id> --document-name AWS-StartPortForwardingSession \
  --parameters portNumber=4800,localPortNumber=4800
```

Then open http://localhost:4800.

## Day to day

Run everything from `/opt/otie/rift-app` as root. Set up this helper once per shell:

```bash
dc() { docker compose -f deploy/staging/compose.yml --env-file /etc/otie/staging.env --env-file /etc/otie/deployed.env "$@"; }
```

- **Deploy.** `git pull && deploy/staging/deploy.sh`. It is safe to run again. It fetches the env file, refuses development settings, builds images tagged with the commit and runs migrations through `infra/scripts/migrate.sh`. Then it brings the stack up on the new tag and waits for every healthcheck. If a migration fails, nothing restarts (ops runbook, "Migration failed").
- **A changed secret.** Put it in Parameter Store, then run `deploy/staging/deploy.sh --skip-build`. The env file is fetched again and containers whose environment changed are recreated.
- **Status.** `dc ps`, plus `docker stats --no-stream` for memory.
- **Logs.** Five groups in CloudWatch Logs: `/otie/staging/{web,worker,gateway,toolhost,vault}`. Locally, `docker logs --tail 200 otie-gateway` works too (Docker's dual logging). Postgres, Caddy and the simulator log only locally (`docker logs otie-postgres`). Logs are metadata only (ADR-0013).
- **Database shell.** `docker exec -it otie-postgres psql -U rift -d rift`. Postgres is never published, not even on the server's loopback.
- **Rollback.** Return to the tag before the last deploy. The images are still on the server, so nothing is rebuilt. Migrations are expand → contract, so the older code still runs on the newer schema:

  ```bash
  sudo OTIE_TAG=$(sed -n 's/^OTIE_PREVIOUS_TAG=//p' /etc/otie/deployed.env) deploy/staging/deploy.sh --skip-build
  ```

  Keep at least the last two tags when you prune images.

- **Stop the stack.** `dc stop`. To remove the containers, use `dc down`. Never use `down -v` on the server: it deletes the database and every household's box folder.
- **Rotate a key.** Delete the parameter, rerun `gen-keys.sh`, then redeploy with `--skip-build`. Rotating `CODE_HASH_KEY` voids open invites and link codes. Rotating `WEB_COOKIE_KEY` signs everyone out of an OAuth step in progress. Never paste `docker compose config` output anywhere: it prints the secrets.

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

## Local proof

`deploy/staging/local-proof.sh` runs this exact `compose.yml` on a laptop and checks it. It:

- builds every image, runs Postgres and the migrate job through `infra/scripts/migrate.sh` (not reported), then brings everything up and waits for each healthcheck
- checks through Caddy that `/signin` answers 200, HTTP redirects to HTTPS, and the pages and vault hosts serve only their routes
- reads the gateway's `/health` and dry-runs the probe
- removes everything, volumes included

The override `compose.local.yml` makes three changes for the laptop:

- the simulator instead of WhatsApp
- `otie.localhost`, `vault.otie.localhost` and `pages.otie.localhost` on Caddy's internal CA
- local logs and dev keys instead of CloudWatch and KMS

On a slow link, serve the two whisper models from a local folder and pass `OTIE_BUILD_ARGS="--build-arg WHISPER_MODEL_URL=http://host.docker.internal:<port>"`. The SHA-256 pins still apply.

## Security trade-offs

Each of these is a deliberate staging choice. Read them before inviting testers.

1. **Households are not isolated from each other or from the services.** In local mode a box agent is a child process of the portal, worker or gateway, running as the same uid (10001) with `BOX_ISOLATION` off (packages/box-provider-local). The per-member Unix users of ADR-0026 apply on Boat, not here.
   - Claude Code has Bash off and `/proc` and the sign-in folders denied, but Codex's read-only sandbox can still read files.
   - A prompt-injected turn could therefore read:
     - another household's workspace and CLI sign-ins
     - the service processes' environment through `/proc/<pid>/environ`, which holds the database URLs, the internal keys and the OAuth, Composio and Resend secrets
   - Mitigations:
     - only invited testers (`WA_ALLOWED_SENDERS`)
     - nonprod-only secrets and keys
     - staging-only OAuth clients
     - no production data
   - The fix is Boat (`BOX_MODE=boat`, already built) or a container-per-household provider. A container provider is a security-boundary change and needs an ADR.
2. **No Docker socket anywhere.** Local boxes are processes, so the worker never starts containers. The pod shares `boxhost`'s process and network namespaces so the three services can see and reach each other's box agents. A container-per-box design would need the socket, which is root on the host. Socket proxies can filter endpoints but not the image or the mounts a create asks for, so it would need a purpose-built launcher.
3. **One instance role for every container.** With the IMDS hop limit at 2, any container, and any box process inside the pod, can get the role's credentials. Those allow KMS on all four keys, reading every `/rift/nonprod` parameter, and writing metrics and logs. ADR-0012 wants only the vault container to hold the vault key; that needs per-task roles (the ECS layout).
4. **Caddy on 80/443 instead of Cloudflare Tunnel** (ADR-0012's v1 edge). The server has open inbound ports, and there is no WAF in front of the portal or the vault form. The vault host serves only `POST /logins` and `POST /checks/code` (16 KB bodies). Anything else on it answers 404.
5. **`RIFT_ENV` is `staging`, not `production`.** The code refuses local boxes in production, so its production-only guards are off:
   - KMS is required
   - dev shortcuts are refused
   - Composio-managed auth is refused

   `deploy.sh` replaces them. It refuses any `RIFT_DEV_*`, `*_DEV_KEY`, `TOOLHOST_DEV_*`, `BROWSER_DEV_ORIGINS`, `WORKER_DEV_PROVIDER`, `EMAIL_DEV_OUTBOX_DIR` or `RIFT_ENV`, and requires the four KMS keys. All images run with `NODE_ENV=production`, so fake Google and Microsoft sign-in are off unless asked for, and asking is refused.

6. **Parents' own WhatsApp reads are on by default** (ADR-0030). Testers can link their personal WhatsApp to this gateway, and ADR-0030 lists the ban risk for those accounts. To keep it off on staging, set `OWN_WA_READ=0` in Parameter Store.
