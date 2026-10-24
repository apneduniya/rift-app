#!/usr/bin/env bash
# Runs the staging compose stack on this machine and checks it, then tears it down (volumes too):
#
#   deploy/staging/local-proof.sh              # build, migrate, up, check, down -v
#   OTIE_SKIP_BUILD=1 deploy/staging/local-proof.sh   # reuse images tagged `local`
#   OTIE_KEEP=1 deploy/staging/local-proof.sh  # leave it running (down: see the last line it prints)
#
# What differs from the server (compose.local.yml): the WhatsApp simulator, otie.localhost,
# vault.otie.localhost and pages.otie.localhost on Caddy's internal CA (127.0.0.1:80/443), local
# logs, and random local dev keys instead of KMS and Parameter Store. Needs Docker and curl.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077

export OTIE_TAG=local
dir=$(mktemp -d)
env_file="$dir/local.env"
hex() { openssl rand -hex 32; }
cat >"$env_file" <<ENV
OTIE_ENV=staging
STAGING_WEB_HOST=otie.localhost
STAGING_VAULT_HOST=vault.otie.localhost
STAGING_PAGES_HOST=pages.otie.localhost
ALERT_EMAIL=ops@example.com
POSTGRES_PASSWORD=$(hex)
RIFT_APP_DB_PASSWORD=$(hex)
CODE_HASH_KEY=$(hex)
WEB_COOKIE_KEY=$(hex)
TURN_TOKEN_KEY=$(hex)
EMAIL_LINK_KEY=$(hex)
CONNECT_LINK_KEY=$(hex)
PORTAL_ACTION_KEY=$(hex)
VAULT_FORM_KEY=$(hex)
VAULT_TASK_KEY=$(hex)
WA_SIM_BOT_TOKEN=$(hex)
BOX_SECRET_DEV_KEY=$(hex)
VAULT_DEV_KEY=$(hex)
SCHOOL_FEED_DEV_KEY=$(hex)
WA_DRIVER=sim
RIFT_WHATSAPP_NUMBER=+99900000000
RIFT_WA_SIM_URL=http://localhost:4800
ENV

compose=(docker compose -f deploy/staging/compose.yml -f deploy/staging/compose.local.yml
  --env-file "$env_file" --profile sim)
down() { "${compose[@]}" --profile migrate down -v --remove-orphans >/dev/null 2>&1 || true; }
if [ "${OTIE_KEEP:-}" != 1 ]; then trap 'down; rm -rf "$dir"' EXIT; fi

[ "${OTIE_SKIP_BUILD:-}" = 1 ] || deploy/staging/build-images.sh local https://vault.otie.localhost --sim

step() { echo "proof: $*" >&2; }
step "postgres"
"${compose[@]}" up -d --wait postgres
step "migrate (through infra/scripts/migrate.sh, not reported)"
OTIE_ENV=staging MIGRATE_REPORT=0 infra/scripts/migrate.sh "${compose[@]}" run --rm migrate
step "up (waits for every healthcheck)"
"${compose[@]}" up -d --wait --wait-timeout 300
"${compose[@]}" ps --format 'table {{.Name}}\t{{.Status}}'

fail=0
check() { # what expected url [curl args…]
  local what=$1 want=$2 url=$3
  shift 3
  local got
  got=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 20 \
    --resolve otie.localhost:443:127.0.0.1 --resolve vault.otie.localhost:443:127.0.0.1 \
    --resolve pages.otie.localhost:443:127.0.0.1 "$@" "$url" || true)
  if [ "$got" = "$want" ]; then step "ok   $what: $got"; else step "FAIL $what: $got (want $want)"; fail=1; fi
}
check "web /signin through Caddy" 200 https://otie.localhost/signin
check "HTTP redirects to HTTPS" 308 http://otie.localhost/signin --resolve otie.localhost:80:127.0.0.1
check "pages host: unknown token page reaches web" 404 https://pages.otie.localhost/p/not-a-token
check "pages host: anything else goes to the portal" 302 https://pages.otie.localhost/signin
check "vault host: GET is not served" 404 https://vault.otie.localhost/health
check "vault host: /fill is not public" 404 https://vault.otie.localhost/fill -X POST
# 415: the vault itself refusing a post that is not a form, so Caddy passed it through.
check "vault host: the form post reaches the vault" 415 https://vault.otie.localhost/logins -X POST

step "gateway /health inside its container"
docker exec otie-gateway node -e "fetch('http://127.0.0.1:4600/health').then(r=>r.json()).then(j=>console.log(JSON.stringify({driver:j.driver,connected:j.connected})))"
step "the pod: a box agent the worker starts is running and reachable from the gateway"
provider=node_modules/.pnpm/@rift+box-provider-local@file+packages+box-provider-local/node_modules/@rift/box-provider-local/dist/index.js
box_js="const { LocalBoxProvider } = await import(process.cwd() + '/$provider');
const p = new LocalBoxProvider({ root: '/workspace/boxes', agentEntry: '/opt/rift/box/dist/main.js', ports: { from: 4910, to: 4999 } });
const box = { boxId: '01a12c9a-3c49-7125-be96-9a19350e1999', externalId: 'local-proof' };
const token = 'proof-token-not-a-secret-000000';
if (process.argv[1] === 'start') await p.start(box, { boxId: box.boxId, agentToken: token });
if (process.argv[1] === 'destroy') await p.destroy(box);
let health = 0;
if ((await p.status(box)) === 'running')
  for (let i = 0; i < 40 && !health; i++)
    health = await fetch((await p.endpoint(box)).url + '/health', { headers: { authorization: 'Bearer ' + token } })
      .then((r) => r.status, () => new Promise((r) => setTimeout(() => r(0), 250)));
console.log(await p.status(box), health);"
box() { docker exec "$1" node --input-type=module -e "$box_js" "$2"; }
want() { if [ "$2" = "$3" ]; then step "ok   $1: $2"; else step "FAIL $1: $2 (want $3)"; fail=1; fi; }
want "worker starts a box" "$(box otie-worker start)" "running 200"
want "gateway sees it on 127.0.0.1" "$(box otie-gateway status)" "running 200"
docker restart otie-worker >/dev/null
want "a worker restart stops the boxes it started" "$(box otie-gateway status)" "stopped 0"
box otie-gateway destroy >/dev/null

step "the probe's metrics (dry run)"
OTIE_ENV=staging PROBE_DRY_RUN=1 infra/probe/otie-probe.sh

if [ "${OTIE_KEEP:-}" = 1 ]; then
  echo "proof: left running. Down: docker compose -f deploy/staging/compose.yml -f deploy/staging/compose.local.yml --env-file $env_file --profile sim --profile migrate down -v" >&2
fi
exit "$fail"
