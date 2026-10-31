#!/usr/bin/env bash
# Local stack: Postgres (docker), WhatsApp simulator, toolhost, box agent, worker, gateway, and the
# sign-up portal on http://localhost:3000 (fake Google, email codes shown on screen; apps connect
# through Composio if COMPOSIO_API_KEY is in .dev/env.sh, else a fake connect).
# First run creates .dev/env.sh with random local secrets. Logs: .dev/logs/. Stop: scripts/dev/down.sh
# Boxes (BOX_MODE=local, the default here): each household gets its own box agent process on a port
# from BOX_LOCAL_PORTS, with its members' own Claude/ChatGPT sign-ins under .box-dev/boxes/<box id>/.
# The shared box on :4900 (RIFT_DEV_CLAUDE_CONFIG_DIR, default ~/.claude) still answers turns of
# people without a household box (seeded simulator users, fake plans). BOX_MODE=shared in
# .dev/env.sh puts everyone on that one box again. docs/engineering/box-manager.md
# Real WhatsApp instead of the simulator: set WA_DRIVER=baileys and WA_ALLOWED_SENDERS in .dev/env.sh,
# then pair once with wa:pair (docs/engineering/whatsapp-live.md).
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .dev/logs .box-dev/boxes
if [ ! -f .dev/env.sh ]; then
  umask 077
  cat > .dev/env.sh <<ENV
export DATABASE_URL=postgres://rift_app:rift_app_dev@127.0.0.1:5432/rift
export DBOS_DATABASE_URL=postgres://rift:rift@127.0.0.1:5432/rift
export MIGRATION_DATABASE_URL=postgres://rift:rift@127.0.0.1:5432/rift
export TURN_TOKEN_KEY=$(openssl rand -hex 32)
export CODE_HASH_KEY=$(openssl rand -hex 32)
export BOX_AGENT_TOKEN=$(openssl rand -hex 24)
export BOX_AGENT_URL=http://127.0.0.1:4900
export BOX_WORKSPACE_ROOT=$PWD/.box-dev
export WORKSPACE_ROOT=$PWD/.box-dev
export TOOLHOST_MCP_URL=http://127.0.0.1:4700/mcp
export WORKER_DEV_PROVIDER=claude
export WA_DRIVER=sim
export CLAUDE_CONFIG_DIR=${RIFT_DEV_CLAUDE_CONFIG_DIR:-$HOME/.claude}
ENV
fi
# Variables added after .dev/env.sh was first written (appended once, never overwritten).
add_env() { grep -q "^export $1=" .dev/env.sh || echo "export $1=$2" >> .dev/env.sh; }
add_env WEB_COOKIE_KEY "$(openssl rand -hex 32)"
add_env PUBLIC_URL http://localhost:3000
add_env RIFT_DEV_FAKE_GOOGLE 1
add_env RIFT_DEV_FAKE_PLAN 1
add_env RIFT_DEV_EMAIL_CODES 1
add_env RIFT_WA_SIM_URL http://localhost:4800
# The simulator's bot endpoint is reachable through a public link (tunnel.sh), so never the default token.
add_env WA_SIM_BOT_TOKEN "$(openssl rand -hex 24)"
add_env RIFT_WHATSAPP_NUMBER +99900000000
add_env SIGNUP_URL http://localhost:3000/start
# Email: no RESEND_API_KEY locally, so email goes to the dev outbox (files, never the console).
add_env EMAIL_LINK_KEY "$(openssl rand -hex 32)"
add_env EMAIL_DEV_OUTBOX_DIR "$PWD/.dev/outbox"
add_env PAGE_BASE_URL http://localhost:3000
# Signs one-tap "connect an app" links Otie sends in chat (toolhost signs, portal checks).
add_env CONNECT_LINK_KEY "$(openssl rand -hex 32)"
# The portal's Approvals page and Undo ask the toolhost to act (portal signs, toolhost checks).
add_env PORTAL_ACTION_KEY "$(openssl rand -hex 32)"
add_env TOOLHOST_URL http://127.0.0.1:4700
# Encrypts the stored WhatsApp session locally (WA_DRIVER=baileys); KMS in staging/production.
add_env WA_AUTH_DEV_KEY "$(openssl rand -hex 32)"
# Household boxes (ADR-0016 §1a): one local box agent per household; secrets encrypted locally.
add_env BOX_MODE local
add_env BOX_LOCAL_ROOT "$PWD/.box-dev/boxes"
add_env BOX_AGENT_ENTRY "$PWD/apps/box/dist/main.js"
add_env BOX_LOCAL_PORTS 4910-4999
add_env BOX_SECRET_DEV_KEY "$(openssl rand -hex 32)"
# School calendar links (ADR-0024) are sealed at rest; the portal and the toolhost share the key.
add_env SCHOOL_FEED_DEV_KEY "$(openssl rand -hex 32)"
# Family Vault and agent browser (ADR-0025): the vault service on :4650 with a local key; the
# browser runner as one local process per read (BROWSER_MODE=local), against the fake MIMS and SLS
# (apps/school-sim, fake phone at http://127.0.0.1:4821/phone). Never real portals locally.
add_env VAULT_DEV_KEY "$(openssl rand -hex 32)"
add_env VAULT_FORM_KEY "$(openssl rand -hex 32)"
add_env VAULT_TASK_KEY "$(openssl rand -hex 32)"
add_env VAULT_URL http://127.0.0.1:4650
add_env VAULT_PUBLIC_URL http://127.0.0.1:4650
add_env BROWSER_MODE local
add_env BROWSER_LOCAL_ROOT "$PWD/.box-dev/browser"
add_env BROWSER_RUNNER_ENTRY "$PWD/apps/browser/dist/main.js"
add_env BROWSER_DEV_ORIGINS "'{\"https://vle.learning.moe.edu.sg\":\"http://127.0.0.1:4820\",\"https://idp.mims.moe.gov.sg\":\"http://127.0.0.1:4821\"}'"
# Otie's browser for bookings (ADR-0033): the toolhost runs one local runner per person, on the
# real public web (its own ports, 4870-4889).
add_env BROWSE_MODE local
pw_cache="$HOME/Library/Caches/ms-playwright"; [ -d "$pw_cache" ] || pw_cache="${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"
add_env PLAYWRIGHT_BROWSERS_PATH "$pw_cache"
# Voice notes (ADR-0014): the whisper.cpp model from scripts/dev/whisper.sh, when it's there.
whisper_dir="${XDG_CACHE_HOME:-$HOME/.cache}/otie/whisper"
[ -f "$whisper_dir/ggml-small.bin" ] && add_env WHISPER_MODEL "$whisper_dir/ggml-small.bin"
[ -f "$whisper_dir/ggml-base.bin" ] && add_env WHISPER_FALLBACK_MODEL "$whisper_dir/ggml-base.bin"
source .dev/env.sh

if [ "${WA_DRIVER:-sim}" = baileys ] && [ -z "${WA_ALLOWED_SENDERS:-}" ] && [ "${WA_OPEN:-}" != 1 ]; then
  echo "WA_DRIVER=baileys needs WA_ALLOWED_SENDERS in .dev/env.sh (or WA_OPEN=1 for a dedicated number)." >&2
  echo "See docs/engineering/whatsapp-live.md." >&2
  exit 1
fi

docker compose up -d postgres >/dev/null
until docker compose exec -T postgres pg_isready -U rift >/dev/null 2>&1; do sleep 1; done
pnpm turbo run build --output-logs=errors-only >/dev/null
pnpm --filter @rift/wa-sim build >/dev/null 2>&1
pnpm --filter @rift/db db:migrate >/dev/null
docker compose exec -T postgres psql -qU rift -d rift -c "alter role rift_app login password 'rift_app_dev'" >/dev/null
pnpm --filter @rift/gateway seed-dev "Priya:+99910000001" "Arjun:+99910000002" >/dev/null

start() { local name=$1; shift; (env "$@" > ".dev/logs/$name.log" 2>&1 & echo $! > ".dev/$name.pid"); }
if [ "${WA_DRIVER:-sim}" = sim ]; then
  start wa-sim WA_SIM_PORT=4800 pnpm --filter @rift/wa-sim start
fi
start toolhost PORT=4700 node apps/toolhost/dist/main.js
start vault    PORT=4650 node apps/vault/dist/main.js
start school-sim pnpm --filter @rift/school-sim dev
start box      BOX_ACCOUNTS=single PORT=4900 node apps/box/dist/main.js
start worker   node apps/worker/dist/main.js
sleep 3
start gateway  node apps/gateway/dist/main.js
# Apps connect through Composio when .dev/env.sh has COMPOSIO_API_KEY; otherwise a dev fake.
# On real WhatsApp the portal links to the Otie number (wa.me), never to the simulator.
web_env=()
[ "${WA_DRIVER:-sim}" = sim ] || web_env=(-u RIFT_WA_SIM_URL)
start web      ${web_env[@]+"${web_env[@]}"} RIFT_DEV_FAKE_APPS="$([ -n "${COMPOSIO_API_KEY:-}" ] && echo 0 || echo 1)" pnpm --filter @rift/web start
if [ "${WA_DRIVER:-sim}" = sim ]; then
  echo "Otie is up. Open http://localhost:4800/?as=Priya and message Otie."
else
  echo "Otie is up on real WhatsApp (allowlist in .dev/env.sh). Not paired yet? In another terminal:"
  echo "  source .dev/env.sh && pnpm --filter @rift/gateway wa:pair -- --qr"
  echo "Gateway log: .dev/logs/gateway.log"
fi
echo "Sign up as someone new: http://localhost:3000/start"
echo "School portal reads use the fake MIMS (aarav_k@students.example.edu.sg / Fake-Sim-Pass-1); fake phone: http://127.0.0.1:4821/phone"
