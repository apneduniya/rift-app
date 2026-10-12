#!/usr/bin/env bash
# Stops what scripts/dev/up.sh started (Postgres keeps running; `pnpm db:down` stops it).
cd "$(dirname "$0")/../../.dev" || exit 0
for f in *.pid; do [ -f "$f" ] && { pkill -P "$(cat "$f")" 2>/dev/null; kill "$(cat "$f")" 2>/dev/null; rm -f "$f"; }; done
echo "Rift is down."
