#!/usr/bin/env bash
# Stops what scripts/dev/up.sh started (Postgres keeps running; `pnpm db:down` stops it).
cd "$(dirname "$0")/../../.dev" || exit 0
# Whole process trees: `pnpm … start` runs the app a few processes down (pnpm → sh → next-server).
killtree() { for child in $(pgrep -P "$1"); do killtree "$child"; done; kill "$1" 2>/dev/null; }
for f in *.pid; do [ -f "$f" ] && { killtree "$(cat "$f")"; rm -f "$f"; }; done
echo "Rift is down."
