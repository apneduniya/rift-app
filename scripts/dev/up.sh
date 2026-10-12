#!/usr/bin/env bash
# Local stack: Postgres (docker), WhatsApp simulator, toolhost, box agent, worker, gateway.
# First run creates .dev/env.sh with random local secrets. Logs: .dev/logs/. Stop: scripts/dev/down.sh
# The box agent runs Claude Code with RIFT_DEV_CLAUDE_CONFIG_DIR (default ~/.claude): every message
# uses that sign-in's Claude plan.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .dev/logs .box-dev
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
source .dev/env.sh

docker compose up -d postgres >/dev/null
until docker compose exec -T postgres pg_isready -U rift >/dev/null 2>&1; do sleep 1; done
pnpm turbo run build --output-logs=errors-only >/dev/null
pnpm --filter @rift/wa-sim build >/dev/null 2>&1
pnpm --filter @rift/db db:migrate >/dev/null
docker compose exec -T postgres psql -qU rift -d rift -c "alter role rift_app login password 'rift_app_dev'" >/dev/null
pnpm --filter @rift/gateway seed-dev "Priya:+99910000001" "Arjun:+99910000002" >/dev/null

start() { local name=$1; shift; (env "$@" > ".dev/logs/$name.log" 2>&1 & echo $! > ".dev/$name.pid"); }
start wa-sim   WA_SIM_PORT=4800 pnpm --filter @rift/wa-sim start
start toolhost PORT=4700 node apps/toolhost/dist/main.js
start box      PORT=4900 node apps/box/dist/main.js
start worker   node apps/worker/dist/main.js
sleep 3
start gateway  node apps/gateway/dist/main.js
echo "Rift is up. Open http://localhost:4800/?as=Priya and message Rift."
