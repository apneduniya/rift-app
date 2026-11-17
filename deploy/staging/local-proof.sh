#!/usr/bin/env bash
# Runs the staging compose stack on this machine and checks it, then tears it down (volumes too):
#
#   deploy/staging/local-proof.sh              # build, migrate, up, check, down -v
#   OTIE_SKIP_BUILD=1 deploy/staging/local-proof.sh   # reuse images tagged `local`
#   OTIE_KEEP=1 deploy/staging/local-proof.sh  # leave it running (down: see the last line it prints)
#
# What differs from the server (compose.local.yml): the WhatsApp simulator, vault.otie.localhost
# and tools.otie.localhost on Caddy's internal CA (127.0.0.1:80/443), PgBouncer on 127.0.0.1:6432
# with a throwaway CA (db-tls.sh) and one server connection, local logs, and random local dev keys
# instead of KMS and Parameter Store. Boat is not reachable from here: BOX_MODE=boat with a fake
# key and BOAT_API_BASE on a closed port, so the stack must come up without calling Boat, and the
# provider is checked against a stub inside the worker container. The portal is not part of this
# stack (it runs on Vercel, ADR-0031): db-proof.mjs connects to PgBouncer the way it does, and the
# tools host's /portal is called with a signed portal action. To run the portal against this stack
# on the laptop, see README.md, "Local proof". Needs Docker, curl and openssl.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077

export OTIE_TAG=local
dir=$(mktemp -d)
env_file="$dir/local.env"
hex() { openssl rand -hex 32; }
cat >"$env_file" <<ENV
OTIE_ENV=staging
STAGING_WEB_HOST=app.otie.localhost
STAGING_VAULT_HOST=vault.otie.localhost
STAGING_PAGES_HOST=share.otie.localhost
STAGING_TOOLS_HOST=tools.otie.localhost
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
BOAT_API_KEY=boat_local_proof_not_a_key
BOAT_ORG=otie-local-proof
BOAT_TEMPLATE=otie-box-v4
BOAT_STARTS_PER_DAY=75
BOAT_API_BASE=http://127.0.0.1:9/api/v1
WA_DRIVER=sim
RIFT_WHATSAPP_NUMBER=+99900000000
RIFT_WA_SIM_URL=http://localhost:4800
# One Postgres connection for every PgBouncer client: db-proof.mjs's leak check depends on it.
PGB_POOL_SIZE=1
ENV

compose=(docker compose -f deploy/staging/compose.yml -f deploy/staging/compose.local.yml
  --env-file "$env_file" --profile sim)
down() { "${compose[@]}" --profile migrate down -v --remove-orphans >/dev/null 2>&1 || true; }
if [ "${OTIE_KEEP:-}" != 1 ]; then trap 'down; rm -rf "$dir"' EXIT; fi

# The box agent bundle (ADR-0037) in this proof's own folder, not /opt (no root needed here).
export OTIE_BUNDLE_DIR="$dir/box-agent"
# Made as this user before compose runs: otherwise a skipped build leaves no bundle, and Docker
# creates the bind mount's source as root, which the EXIT trap can't remove (review bot on #115).
# An empty bundle only logs box_agent_bundle_missing.
mkdir -p "$OTIE_BUNDLE_DIR"
[ "${OTIE_SKIP_BUILD:-}" = 1 ] || deploy/staging/build-images.sh local --sim
[ -e "$OTIE_BUNDLE_DIR/${OTIE_TAG:-local}.tgz" ] || : >"$OTIE_BUNDLE_DIR/${OTIE_TAG:-local}.tgz"

# PgBouncer's certificate, as db-tls.sh makes the server's. The proof connects from a container
# by IP: on Linux on the host's network (127.0.0.1), with Docker Desktop through host-gateway
# (which reaches ports published on the host's loopback). Both addresses go in the certificate;
# `bad_name` resolves to the same place but is not in it.
if [ "$(uname -s)" = Linux ]; then
  proof_net=(--network host --add-host otie-host:127.0.0.1)
  proof_ip=127.0.0.1
  bad_name=otie-host
else
  proof_net=(--add-host otie-host:host-gateway)
  proof_ip=$(docker run --rm --add-host otie-host:host-gateway --entrypoint getent otie-pgbouncer:local \
    ahostsv4 otie-host | awk 'NR == 1 { print $1 }')
  bad_name=otie-host
fi
deploy/staging/db-tls.sh "$dir/tls" --ip 127.0.0.1 --ip "$proof_ip" --dns db.otie.localhost 2>/dev/null
deploy/staging/db-tls.sh "$dir/wrong" --ip 127.0.0.1 --ip "$proof_ip" 2>/dev/null
printf 'DB_TLS_CERT_B64=%s\nDB_TLS_KEY_B64=%s\n' "$(cat "$dir/tls/server.crt.b64")" \
  "$(cat "$dir/tls/server.key.b64")" >>"$env_file"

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
    --resolve vault.otie.localhost:443:127.0.0.1 --resolve tools.otie.localhost:443:127.0.0.1 \
    "$@" "$url" || true)
  if [ "$got" = "$want" ]; then step "ok   $what: $got"; else step "FAIL $what: $got (want $want)"; fail=1; fi
}
want() { if [ "$2" = "$3" ]; then step "ok   $1: $2"; else step "FAIL $1: $2 (want $3)"; fail=1; fi; }

check "HTTP redirects to HTTPS" 308 http://vault.otie.localhost/logins \
  --resolve vault.otie.localhost:80:127.0.0.1
check "vault host: GET is not served" 404 https://vault.otie.localhost/health
# /fill and /check-code are public for the browser runner (ADR-0025, school reads on 2026-11-09).
# 401 is the vault refusing a missing or forged task token, so Caddy passed it through.
check "vault host: /fill without a task token is refused" 401 https://vault.otie.localhost/fill -X POST
check "vault host: /fill with a forged task token is refused" 401 https://vault.otie.localhost/fill \
  -X POST -H 'authorization: Bearer not-a-token' -H 'content-type: application/json' -d '{}'
check "vault host: /check-code without a task token is refused" 401 \
  https://vault.otie.localhost/check-code -X POST
check "vault host: /fill/x is not served" 404 https://vault.otie.localhost/fill/x -X POST
check "vault host: GET /fill is not served" 404 https://vault.otie.localhost/fill
# 415: the vault itself refusing a post that is not a form, so Caddy passed it through.
check "vault host: the form post reaches the vault" 415 https://vault.otie.localhost/logins -X POST

# The tools host: only /mcp, as boxes call it. 401 is the toolhost refusing a missing token, so
# Caddy passed the request through; 404 is Caddy.
check "tools host: /mcp without a token reaches the toolhost" 401 https://tools.otie.localhost/mcp \
  -X POST -H 'content-type: application/json' -d '{}'
check "tools host: /mcp with a forged token" 401 https://tools.otie.localhost/mcp \
  -X POST -H 'authorization: Bearer not-a-token' -d '{}'
check "tools host: /health is not public" 404 https://tools.otie.localhost/health
check "tools host: /jobs is not public" 404 https://tools.otie.localhost/jobs -X POST
check "tools host: / is not served" 404 https://tools.otie.localhost/
check "tools host: /mcp/x is not served" 404 https://tools.otie.localhost/mcp/x -X POST
check "tools host: /mcp?x=1 is not served by the toolhost" 404 "https://tools.otie.localhost/mcp?x=1" -X POST
check "tools host: PUT /mcp is not served" 404 https://tools.otie.localhost/mcp -X PUT
head -c 300000 /dev/zero >"$dir/big"
check "tools host: a body over 256 KB is refused" 413 https://tools.otie.localhost/mcp \
  -X POST --data-binary "@$dir/big"

step "tools host: an MCP initialize with a real turn token (what a box's CLI sends first)"
# Signed inside the worker with its TURN_TOKEN_KEY; the token is printed only to this pipe.
token=$(docker exec otie-worker node --input-type=module -e "
const { signTurnToken } = await import('@rift/tools');
const id = () => crypto.randomUUID();
process.stdout.write(await signTurnToken({ userId: id(), turnId: id(), conversationId: id(),
  scope: { kind: 'private' }, tainted: false, run: { kind: 'interactive' } }, process.env.TURN_TOKEN_KEY));")
init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"local-proof","version":"0"}}}'
check "tools host: initialize with a turn token" 200 https://tools.otie.localhost/mcp -X POST \
  -H "authorization: Bearer $token" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' -d "$init"
service=$(docker exec otie-worker node --input-type=module -e "
const { signServiceToken } = await import('@rift/tools');
process.stdout.write(await signServiceToken({ job: 'week_refresh', householdId: crypto.randomUUID() }, process.env.TURN_TOKEN_KEY));")
check "tools host: /jobs with a valid service token is still not public" 404 \
  https://tools.otie.localhost/jobs -X POST -H "authorization: Bearer $service"

step "tools host: /portal, as the portal on Vercel calls it (Approvals, Undo, Family Week)"
check "tools host: /portal without a token reaches the toolhost" 401 https://tools.otie.localhost/portal -X POST
check "tools host: /portal with a forged token" 401 https://tools.otie.localhost/portal -X POST \
  -H 'authorization: Bearer not.a-token'
check "tools host: GET /portal is not served" 404 https://tools.otie.localhost/portal
check "tools host: /portal?x=1 is not served by the toolhost" 404 "https://tools.otie.localhost/portal?x=1" -X POST
# Signed inside the toolhost with its PORTAL_ACTION_KEY, as the portal signs one, for a person
# who exists: a real answer for an approval that does not (200, ok false), so the token passed,
# the toolhost read the database as that person and answered.
person=$(docker exec otie-toolhost node --input-type=module -e "
const { uuidv7 } = await import('@rift/core');
process.stdout.write(uuidv7());")
docker exec otie-postgres psql -qAt -U rift -d rift -c \
  "insert into app.users (id, display_name) values ('$person', 'Proof Parent')" >/dev/null
portal=$(docker exec -e PROOF_PERSON="$person" otie-toolhost node --input-type=module -e "
const { signPortalAction, uuidv7 } = await import('@rift/core');
process.stdout.write(signPortalAction(process.env.PROOF_PERSON, { op: 'approval', approvalId: uuidv7(), answer: 'yes' }, process.env.PORTAL_ACTION_KEY, Date.now()));")
check "tools host: /portal with a portal-action token" 200 https://tools.otie.localhost/portal -X POST \
  -H "authorization: Bearer $portal"
unset token service portal

step "the database endpoint from outside (db-proof.mjs: verify-full, rift_app only, RLS, DBOS)"
if docker run --rm "${proof_net[@]}" --user "$(id -u):$(id -g)" --env-file "$env_file" \
  -e DB_PROOF_IP="$proof_ip" -e DB_PROOF_NAME="$bad_name" \
  -e DB_PROOF_CA=/proof/ca.crt -e DB_PROOF_WRONG_CA=/proof/wrong.crt \
  -v "$PWD/deploy/staging/db-proof.mjs:/opt/otie/worker/db-proof.mjs:ro" \
  -v "$dir/tls/ca.crt:/proof/ca.crt:ro" -v "$dir/wrong/ca.crt:/proof/wrong.crt:ro" \
  -w /opt/otie/worker otie-worker:local node db-proof.mjs >"$dir/db-proof.log" 2>&1; then :; else fail=1; fi
sed 's/^/proof:   /' "$dir/db-proof.log" >&2

step "the worker: jobs on the internal toolhost, turns handed the public /mcp"
want "worker TOOLHOST_MCP_URL" "$(docker exec otie-worker node -e 'console.log(process.env.TOOLHOST_MCP_URL)')" \
  https://tools.otie.localhost/mcp
want "worker reaches /jobs internally (401 without a token)" \
  "$(docker exec otie-worker node -e "fetch(process.env.TOOLHOST_JOBS_URL,{method:'POST'}).then(r=>console.log(r.status),()=>console.log(0))")" 401

step "boxes: Boat settings parse in the worker and gateway, and the provider calls Boat as configured"
# A stub Boat API inside the container (the real BOAT_API_BASE is a closed port): one sandbox read.
boat_js="const { parseBoxConfig, providerFor } = await import('@rift/box-runtime');
const { createServer } = await import('node:http');
const c = parseBoxConfig(process.env);
let seen = '';
const stub = createServer((req, res) => {
  const key = req.headers.authorization === 'Bearer ' + process.env.BOAT_API_KEY;
  seen = [req.method, req.url, key ? 'key' : 'no-key', req.headers['x-boat-org'] ?? 'no-org'].join(' ');
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ sandbox: { id: 'bx_proof', state: 'archived' } }));
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const p = providerFor({ ...c, apiBase: 'http://127.0.0.1:' + stub.address().port + '/api/v1' });
const state = await p.status({ boxId: 'proof', externalId: 'bx_proof' });
stub.close();
console.log([c.mode, c.template, c.org, c.startsPerDay, p.driver, state, seen].join(' '));"
for svc in worker gateway; do
  want "$svc box provider" "$(docker exec "otie-$svc" node --input-type=module -e "$boat_js")" \
    "boat otie-box-v4 otie-local-proof 75 boat stopped GET /api/v1/sandboxes/bx_proof key otie-local-proof"
done
want "gateway wakes boxes on the first message (BOX_WAKE_ON_MESSAGE unset)" \
  "$(docker exec otie-gateway node -e 'console.log(process.env.BOX_WAKE_ON_MESSAGE ?? "unset")')" unset

step "gateway /health inside its container"
docker exec otie-gateway node -e "fetch('http://127.0.0.1:4600/health').then(r=>r.json()).then(j=>console.log(JSON.stringify({driver:j.driver,connected:j.connected})))"
step "a minute of sweeps without Boat: the worker and gateway stay up"
sleep 65
for svc in worker gateway pgbouncer; do
  want "$svc after a minute" "$(docker inspect -f '{{.State.Health.Status}} restarts={{.RestartCount}}' "otie-$svc")" \
    "healthy restarts=0"
done

step "the probe's metrics (dry run)"
OTIE_ENV=staging PROBE_DRY_RUN=1 infra/probe/otie-probe.sh

if [ "${OTIE_KEEP:-}" = 1 ]; then
  echo "proof: left running. Down: docker compose -f deploy/staging/compose.yml -f deploy/staging/compose.local.yml --env-file $env_file --profile sim --profile migrate down -v" >&2
fi
exit "$fail"
