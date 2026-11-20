#!/usr/bin/env bash
# The family Vault and school-portal reads end to end (ADR-0025), isolated from the dev stack:
#   its own Postgres container on 127.0.0.1:55440 (never the shared dev database), the vault
#   service (:4652), the fake MIMS/SLS (school-sim, :4822/:4823), the toolhost (:4797, where the
#   model's `school_portal_read` runs through the policy and `runTool`), the real worker with local
#   browser runners (Chromium), and the portal as a production build (`next build` + `next start`
#   on :3100, so the production CSP applies). Then Playwright posts /vault/add and
#   /vault/check/:id in a real browser: save → sign-in check → Singpass on the fake phone → a
#   typed SMS code → a model read asked over MCP, approved on the Approvals page. Everything is
#   torn down at the end, pass or fail. Also: the WhatsApp simulator (:4801) and the gateway, for
#   a password pasted into chat (scrubbed before it's stored, answered with the Vault link).
#
#   pnpm e2e:vault            # build, run, clean up
#   KEEP=1 pnpm e2e:vault     # leave everything running afterwards (stop with: scripts/e2e/vault.sh down)
#   BROWSER=boat BOAT_ENV_FILE=…/.dev/env.sh pnpm e2e:vault
#                             # live check: real Boat browser VMs from BROWSER_BOAT_TEMPLATE (default
#                             # otie-browser-devcheck), reaching the vault service and the fake portal
#                             # through trycloudflare.com tunnels; reports VM start times and cost, and
#                             # checks that no sandbox is left. Never a real portal.
#
# Needs Docker and Playwright's Chromium (pnpm --filter @rift/browser-runner exec playwright install chromium).
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
E2E=$ROOT/.e2e-vault
PG_NAME=otie-vault-e2e-pg
PG_PORT=55440
WEB_PORT=3100
VAULT_PORT=4652
VLE_PORT=4822
IDP_PORT=4823
TOOLHOST_PORT=4797
SIM_PORT=4801
GATEWAY_HEALTH_PORT=4601

down() {
  for f in "$E2E"/*.pid; do
    [ -f "$f" ] || continue
    pid=$(cat "$f")
    for child in $(pgrep -P "$pid" 2>/dev/null); do pkill -P "$child" 2>/dev/null || true; kill "$child" 2>/dev/null || true; done
    kill "$pid" 2>/dev/null || true
    rm -f "$f"
  done
  # Browser runners are detached (their own process group), one per read.
  for f in "$E2E"/browser/*/agent.json; do
    [ -f "$f" ] || continue
    pid=$(sed -E 's/.*"pid":([0-9]+).*/\1/' "$f")
    [ -n "$pid" ] && { kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true; }
  done
  for port in $WEB_PORT $VAULT_PORT $VLE_PORT $IDP_PORT $TOOLHOST_PORT $SIM_PORT $GATEWAY_HEALTH_PORT; do
    for pid in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null); do kill "$pid" 2>/dev/null || true; done
  done
  docker rm -fv "$PG_NAME" >/dev/null 2>&1 || true
  rm -rf "$E2E"
}
if [ "${1:-}" = down ]; then down; echo "vault e2e: cleaned up"; exit 0; fi

down
mkdir -p "$E2E/logs" "$E2E/browser" "$E2E/boxes"
[ "${KEEP:-}" = 1 ] || trap down EXIT

hex() { openssl rand -hex "$1"; }
BROWSER=${BROWSER:-local}
if [ "$BROWSER" = boat ]; then
  command -v cloudflared >/dev/null || { echo "Install cloudflared" >&2; exit 1; }
  # Only the Boat key and org, never the rest of the dev environment (and never printed).
  BOAT_API_KEY=$(bash -c 'source "$1" >/dev/null 2>&1; printf %s "${BOAT_API_KEY:-}"' _ "${BOAT_ENV_FILE:-$ROOT/.dev/env.sh}")
  BOAT_ORG=$(bash -c 'source "$1" >/dev/null 2>&1; printf %s "${BOAT_ORG:-}"' _ "${BOAT_ENV_FILE:-$ROOT/.dev/env.sh}")
  [ -n "$BOAT_API_KEY" ] || { echo "BOAT_API_KEY not found" >&2; exit 1; }
fi
open_tunnel() { # name port → the public https URL
  local log="$E2E/logs/tunnel-$1.log"
  cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$2" > "$log" 2>&1 &
  echo $! > "$E2E/tunnel-$1.pid"
  for _ in $(seq 60); do
    local url
    url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$log" | head -1 || true)
    [ -n "$url" ] && { echo "$url"; return; }
    sleep 1
  done
  echo "vault e2e: no tunnel for $1" >&2
  exit 1
}
ADMIN_URL=postgres://rift:rift@127.0.0.1:$PG_PORT/rift
APP_URL=postgres://rift_app:rift_app_e2e@127.0.0.1:$PG_PORT/rift
pw_cache="$HOME/Library/Caches/ms-playwright"; [ -d "$pw_cache" ] || pw_cache="${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$pw_cache}
VAULT_FORM_KEY=$(hex 32)
VAULT_TASK_KEY=$(hex 32)
CODE_HASH_KEY=$(hex 32)
TURN_TOKEN_KEY=$(hex 32)
PORTAL_ACTION_KEY=$(hex 32)
PUBLIC_URL=http://localhost:$WEB_PORT
SPECS=(e2e/vault.spec.ts)
if [ "${CI_FULL_BROWSER:-}" = 1 ]; then
  SPECS=()
  selection=$(node scripts/ci/browser-suites.mjs vault)
  while IFS= read -r spec; do SPECS+=("$spec"); done <<< "$selection"
fi
VAULT_PUBLIC_URL=http://127.0.0.1:$VAULT_PORT
VLE_URL=http://127.0.0.1:$VLE_PORT
IDP_URL=http://127.0.0.1:$IDP_PORT
VAULT_URL_FOR_VM=$VAULT_PUBLIC_URL
SIM_PUBLIC=()
BROWSER_ENV=(BROWSER_MODE=local BROWSER_LOCAL_ROOT="$E2E/browser"
  BROWSER_RUNNER_ENTRY="$ROOT/apps/browser/dist/main.js" BROWSER_LOCAL_PORTS=4870-4889)
if [ "$BROWSER" = boat ]; then
  echo "vault e2e: tunnels for the vault service and the fake portal"
  VAULT_URL_FOR_VM=$(open_tunnel vault $VAULT_PORT)
  VLE_URL=$(open_tunnel vle $VLE_PORT)
  IDP_URL=$(open_tunnel idp $IDP_PORT)
  SIM_PUBLIC=(SCHOOL_SIM_VLE_PUBLIC_URL=$VLE_URL SCHOOL_SIM_IDP_PUBLIC_URL=$IDP_URL)
  BROWSER_ENV=(BROWSER_MODE=boat BOAT_API_KEY="$BOAT_API_KEY"
    BROWSER_BOAT_TEMPLATE="${BROWSER_BOAT_TEMPLATE:-otie-browser-devcheck}"
    ${BOAT_ORG:+BOAT_ORG="$BOAT_ORG"})
fi
DEV_ORIGINS="{\"https://vle.learning.moe.edu.sg\":\"$VLE_URL\",\"https://idp.mims.moe.gov.sg\":\"$IDP_URL\"}"

echo "vault e2e: Postgres on :$PG_PORT"
docker run -d --name "$PG_NAME" -p "127.0.0.1:$PG_PORT:5432" \
  -e POSTGRES_USER=rift -e POSTGRES_PASSWORD=rift -e POSTGRES_DB=rift pgvector/pgvector:pg18 >/dev/null
until docker exec "$PG_NAME" pg_isready -U rift -d rift >/dev/null 2>&1; do sleep 1; done
sleep 1

echo "vault e2e: build (the portal with VAULT_PUBLIC_URL in its CSP)"
VAULT_PUBLIC_URL=$VAULT_PUBLIC_URL pnpm turbo run build --output-logs=errors-only >/dev/null
MIGRATION_DATABASE_URL=$ADMIN_URL pnpm --filter @rift/db db:migrate >/dev/null
docker exec "$PG_NAME" psql -qU rift -d rift -c "alter role rift_app login password 'rift_app_e2e'" >/dev/null
MIGRATION_DATABASE_URL=$ADMIN_URL pnpm --filter @rift/gateway seed-dev "Priya:+99910000001" >/dev/null
SIM_TOKEN=$(hex 24)

start() { local name=$1; shift; (env "$@" > "$E2E/logs/$name.log" 2>&1 & echo $! > "$E2E/$name.pid"); }
start wa-sim WA_SIM_PORT=$SIM_PORT WA_SIM_DATA_DIR="$E2E/wa-sim" WA_SIM_BOT_TOKEN=$SIM_TOKEN \
  pnpm --filter @rift/wa-sim exec tsx src/server/main.ts
start school-sim SCHOOL_SIM_VLE_PORT=$VLE_PORT SCHOOL_SIM_IDP_PORT=$IDP_PORT ${SIM_PUBLIC[@]+"${SIM_PUBLIC[@]}"} \
  node apps/school-sim/dist/main.js
start vault DATABASE_URL=$APP_URL PORT=$VAULT_PORT VAULT_DEV_KEY="$(hex 32)" \
  VAULT_FORM_KEY=$VAULT_FORM_KEY VAULT_TASK_KEY=$VAULT_TASK_KEY PUBLIC_URL=$PUBLIC_URL \
  node apps/vault/dist/main.js
start_toolhost() {
  start toolhost DATABASE_URL=$APP_URL PORT=$TOOLHOST_PORT TURN_TOKEN_KEY=$TURN_TOKEN_KEY \
  PORTAL_ACTION_KEY=$PORTAL_ACTION_KEY PUBLIC_URL=$PUBLIC_URL BROWSER_MODE=$BROWSER TOOLHOST_DEV_FAKE_APPS=$1 \
  node apps/toolhost/dist/main.js
}
start_toolhost 1
start worker DATABASE_URL=$APP_URL DBOS_DATABASE_URL=$ADMIN_URL TURN_TOKEN_KEY=$TURN_TOKEN_KEY \
  TOOLHOST_MCP_URL=http://127.0.0.1:$TOOLHOST_PORT/mcp \
  BOX_MODE=local BOX_LOCAL_ROOT="$E2E/boxes" BOX_AGENT_ENTRY="$ROOT/apps/box/dist/main.js" \
  BOX_SECRET_DEV_KEY="$(hex 32)" BOX_DEV_FALLBACK=0 \
  "${BROWSER_ENV[@]}" \
  BROWSER_DEV_ORIGINS="$DEV_ORIGINS" VAULT_URL=$VAULT_URL_FOR_VM VAULT_TASK_KEY=$VAULT_TASK_KEY \
  PUBLIC_URL=$PUBLIC_URL PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" \
  node apps/worker/dist/main.js
start web DATABASE_URL=$APP_URL CODE_HASH_KEY=$CODE_HASH_KEY WEB_COOKIE_KEY="$(hex 32)" \
  PUBLIC_URL=$PUBLIC_URL RIFT_DEV_FAKE_GOOGLE=1 RIFT_DEV_FAKE_MICROSOFT=1 RIFT_DEV_FAKE_PLAN=1 RIFT_DEV_FAKE_APPS=1 \
  SCHOOL_FEED_DEV_KEY="$(hex 32)" \
  VAULT_PUBLIC_URL=$VAULT_PUBLIC_URL VAULT_FORM_KEY=$VAULT_FORM_KEY \
  TOOLHOST_URL=http://127.0.0.1:$TOOLHOST_PORT PORTAL_ACTION_KEY=$PORTAL_ACTION_KEY \
  pnpm --filter @rift/web exec next start -p $WEB_PORT

wait_for() { for _ in $(seq 1 60); do curl -sf "$1" >/dev/null 2>&1 && return 0; sleep 1; done; echo "vault e2e: $1 never came up (logs: $E2E/logs)" >&2; exit 1; }
wait_for "http://127.0.0.1:$SIM_PORT/"
start gateway DATABASE_URL=$APP_URL DBOS_DATABASE_URL=$ADMIN_URL CODE_HASH_KEY=$CODE_HASH_KEY \
  WA_DRIVER=sim WA_SIM_URL=ws://127.0.0.1:$SIM_PORT/bot WA_SIM_BOT_TOKEN=$SIM_TOKEN \
  SIGNUP_URL=$PUBLIC_URL/start WA_HEALTH_PORT=$GATEWAY_HEALTH_PORT BOX_MODE=local \
  BOX_LOCAL_ROOT="$E2E/boxes" BOX_AGENT_ENTRY="$ROOT/apps/box/dist/main.js" \
  BOX_SECRET_DEV_KEY="$(hex 32)" BOX_DEV_FALLBACK=0 BOX_WAKE_ON_MESSAGE=0 \
  node apps/gateway/dist/main.js
wait_for "http://127.0.0.1:$VAULT_PORT/health"
wait_for "http://127.0.0.1:$VLE_PORT/login"
wait_for "http://127.0.0.1:$TOOLHOST_PORT/health"
wait_for "$PUBLIC_URL/signin"

echo "vault e2e: Playwright"
status=0
for spec in "${SPECS[@]}"; do
  if [ "$spec" = e2e/week.spec.ts ]; then
    # Week seeds its own calendar snapshots; connector refreshes must not replace them.
    pid=$(cat "$E2E/toolhost.pid")
    kill "$pid"
    for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    if kill -0 "$pid" 2>/dev/null; then echo "toolhost did not stop" >&2; exit 1; fi
    start_toolhost 0
    wait_for "http://127.0.0.1:$TOOLHOST_PORT/health"
  fi
  RIFT_WEB_URL=$PUBLIC_URL RIFT_E2E_DATABASE_URL=$ADMIN_URL RIFT_E2E_APP_DATABASE_URL=$APP_URL RIFT_E2E_CODE_HASH_KEY=$CODE_HASH_KEY \
    RIFT_E2E_PHONE_URL=http://127.0.0.1:$IDP_PORT/phone \
    RIFT_E2E_SIM_URL=ws://127.0.0.1:$SIM_PORT/ui \
    RIFT_E2E_TOOLHOST_URL=http://127.0.0.1:$TOOLHOST_PORT RIFT_E2E_TURN_TOKEN_KEY=$TURN_TOKEN_KEY \
    pnpm --filter @rift/web exec playwright test "$spec" --output "test-results/${spec##*/}" --workers=1 --forbid-only || status=$?
done
if [ "$BROWSER" = boat ]; then
  echo "vault e2e: Boat browser VMs"
  docker exec "$PG_NAME" psql -qU rift -d rift -c "select v.reads, round(extract(epoch from (v.stopped_at - v.started_at))::numeric, 1) as seconds_running, v.stopped_at is not null as stopped from app.browser_vm_starts v order by v.started_at"
  docker exec "$PG_NAME" psql -qtU rift -d rift -c "select 'VM starts: ' || count(*) || ', reads: ' || coalesce(sum(reads), 0) || ', VM seconds: ' || round(coalesce(sum(extract(epoch from (coalesce(stopped_at, now()) - started_at))), 0)::numeric, 1) || ', cost at \$0.018/h: \$' || round((coalesce(sum(extract(epoch from (coalesce(stopped_at, now()) - started_at))), 0) / 3600 * 0.018)::numeric, 5) from app.browser_vm_starts"
  grep -h '"browser_vm_up"' "$E2E/logs/worker.log" || true
  left=1
  for _ in $(seq 1 30); do
    left=$(curl -fsS -H "authorization: Bearer $BOAT_API_KEY" ${BOAT_ORG:+-H "x-boat-org: $BOAT_ORG"} https://boat.dev/api/v1/sandboxes \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log((JSON.parse(s).sandboxes??[]).length))')
    [ "$left" = 0 ] && break
    sleep 5
  done
  echo "vault e2e: Boat sandboxes left: $left"
  [ "$left" = 0 ] || status=1
fi
# Logs are output too: no saved password may appear in any service's log (ADR-0025).
for secret in Fake-Sim-Pass-1 Fake-Sim-Pass-2 Fake-Sim-Pass-3; do
  if grep -rqF "$secret" "$E2E/logs"; then echo "vault e2e: a password is in the logs" >&2; status=1; fi
done
if [ $status -ne 0 ]; then
  echo "vault e2e: FAILED. Logs:" >&2
  for f in "$E2E"/logs/*.log "$E2E"/browser/*/agent.log; do
    [ -f "$f" ] || continue
    echo "--- $f" >&2
    tail -40 "$f" >&2
  done
  [ "${KEEP:-}" = 1 ] || cp -R "$E2E/logs" "${TMPDIR:-/tmp}/otie-vault-e2e-logs" 2>/dev/null || true
fi
exit $status
