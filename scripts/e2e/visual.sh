#!/usr/bin/env bash
# Otie UI acceptance (WP10, docs/design/otie-ui-integration.md §2.6): every route at 1440, 820 and
# 390 wide under `next build` + `next start` (the production CSP), side by side with the approved
# prototype, with no CSP violations, page errors or sideways overflow, plus keyboard and
# reduced-motion checks. Isolated from the dev stack: its own Postgres on 127.0.0.1:55441, the
# portal alone on :3102 (no toolhost: Undo and Yes/No show their "in your chat" state). The
# prototype is the reference copy in docs/design/otie-ui-prototype, read from files by Playwright;
# its own server never runs. Fictional family only. Everything is torn down at the end.
#
#   pnpm e2e:visual                       # build, run, clean up; sheets in /tmp/otie-visual
#   VISUAL_OUT=/tmp/x pnpm e2e:visual     # elsewhere
#   KEEP=1 pnpm e2e:visual                # leave it running (stop: scripts/e2e/visual.sh down)
#   SKIP_BUILD=1 pnpm e2e:visual          # reuse the last build
#   VISUAL_PG_PORT=55451 VISUAL_WEB_PORT=3112 VISUAL_PG_NAME=otie-visual-b pnpm e2e:visual
#                                         # a second run beside another (its own ports and container)
#   VISUAL_SPEC=e2e/responsive.spec.ts    # another suite on the same stack (pnpm e2e:responsive)
#
# Needs Docker and Playwright's Chromium (pnpm --filter @rift/web exec playwright install chromium).
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
E2E=$ROOT/.e2e-visual
PG_NAME=${VISUAL_PG_NAME:-otie-visual-e2e-pg}
PG_PORT=${VISUAL_PG_PORT:-55441}
WEB_PORT=${VISUAL_WEB_PORT:-3102}

down() {
  if [ -f "$E2E/web.pid" ]; then
    pid=$(cat "$E2E/web.pid")
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  fi
  for pid in $(lsof -ti "tcp:$WEB_PORT" -sTCP:LISTEN 2>/dev/null); do kill "$pid" 2>/dev/null || true; done
  docker rm -fv "$PG_NAME" >/dev/null 2>&1 || true
  rm -rf "$E2E"
}
if [ "${1:-}" = down ]; then down; echo "visual e2e: cleaned up"; exit 0; fi

down
mkdir -p "$E2E/logs"
[ "${KEEP:-}" = 1 ] || trap down EXIT

PROTOTYPE_DIR=${PROTOTYPE_DIR:-$ROOT/docs/design/otie-ui-prototype}
if [ ! -f "$PROTOTYPE_DIR/portal.html" ]; then
  echo "visual e2e: no prototype at $PROTOTYPE_DIR (the reference copy); only our side is captured" >&2
  PROTOTYPE_DIR=
fi
hex() { openssl rand -hex "$1"; }
SPEC=${VISUAL_SPEC:-e2e/visual.spec.ts}
SPECS=("$SPEC")
if [ "${CI_FULL_BROWSER:-}" = 1 ]; then
  SPECS=()
  selection=$(node scripts/ci/browser-suites.mjs visual)
  while IFS= read -r spec; do SPECS+=("$spec"); done <<< "$selection"
fi
# Signs the plan reconnect link the responsive suite opens (/reconnect/[token]).
CONNECT_LINK_KEY=$(hex 32)
ADMIN_URL=postgres://rift:rift@127.0.0.1:$PG_PORT/rift
APP_URL=postgres://rift_app:rift_app_e2e@127.0.0.1:$PG_PORT/rift
PUBLIC_URL=http://localhost:$WEB_PORT
pw_cache="$HOME/Library/Caches/ms-playwright"; [ -d "$pw_cache" ] || pw_cache="${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$pw_cache}

echo "visual e2e: Postgres on :$PG_PORT"
docker run -d --name "$PG_NAME" -p "127.0.0.1:$PG_PORT:5432" \
  -e POSTGRES_USER=rift -e POSTGRES_PASSWORD=rift -e POSTGRES_DB=rift pgvector/pgvector:pg18 >/dev/null
until docker exec "$PG_NAME" pg_isready -U rift -d rift >/dev/null 2>&1; do sleep 1; done
sleep 1

if [ "${SKIP_BUILD:-}" != 1 ]; then
  echo "visual e2e: build (next build)"
  pnpm turbo run build --filter=@rift/web... --output-logs=errors-only >/dev/null
fi
MIGRATION_DATABASE_URL=$ADMIN_URL pnpm --filter @rift/db db:migrate >/dev/null
docker exec "$PG_NAME" psql -qU rift -d rift -c "alter role rift_app login password 'rift_app_e2e'" >/dev/null

(env DATABASE_URL=$APP_URL CODE_HASH_KEY="$(hex 32)" WEB_COOKIE_KEY="$(hex 32)" \
  PUBLIC_URL=$PUBLIC_URL RIFT_DEV_FAKE_GOOGLE=1 RIFT_DEV_UI=1 CONNECT_LINK_KEY=$CONNECT_LINK_KEY \
  VAULT_PUBLIC_URL=http://localhost:4659 VAULT_FORM_KEY="$(hex 32)" \
  pnpm --filter @rift/web exec next start -p $WEB_PORT > "$E2E/logs/web.log" 2>&1 & echo $! > "$E2E/web.pid")
for _ in $(seq 1 60); do curl -sf "$PUBLIC_URL/signin" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "$PUBLIC_URL/signin" >/dev/null || { echo "visual e2e: the portal never came up" >&2; tail -40 "$E2E/logs/web.log" >&2; exit 1; }

echo "visual e2e: Playwright"
status=0
for spec in "${SPECS[@]}"; do
  # A worker caches imported seed modules between files; each spec needs fresh fixture IDs.
  RIFT_WEB_URL=$PUBLIC_URL RIFT_E2E_DATABASE_URL=$ADMIN_URL RIFT_E2E_APP_DATABASE_URL=$APP_URL \
    PROTOTYPE_DIR=$PROTOTYPE_DIR VISUAL_OUT=${VISUAL_OUT:-/tmp/otie-visual} CONNECT_LINK_KEY=$CONNECT_LINK_KEY \
    pnpm --filter @rift/web exec playwright test "$spec" --output "test-results/${spec##*/}" --workers=1 --forbid-only "$@" || status=$?
done
if [ "$SPEC" = e2e/visual.spec.ts ]; then
  echo "visual e2e: screenshots and side-by-side sheets in ${VISUAL_OUT:-/tmp/otie-visual}"
else
  echo "visual e2e: $SPEC findings in ${RESPONSIVE_OUT:-/tmp/otie-responsive}"
fi
if [ $status -ne 0 ]; then
  echo "visual e2e: FAILED. Portal log:" >&2
  tail -40 "$E2E/logs/web.log" >&2
fi
exit $status
