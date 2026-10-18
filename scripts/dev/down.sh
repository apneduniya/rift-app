#!/usr/bin/env bash
# Stops what scripts/dev/up.sh started (Postgres keeps running; `pnpm db:down` stops it).
cd "$(dirname "$0")/../../.dev" || exit 0
# Whole process trees: `pnpm … start` runs the app a few processes down (pnpm → sh → next-server).
killtree() { for child in $(pgrep -P "$1"); do killtree "$child"; done; kill "$1" 2>/dev/null; }
for f in *.pid; do [ -f "$f" ] && { killtree "$(cat "$f")"; rm -f "$f"; }; done
# Anything still listening on Otie's ports (e.g. a server whose launcher exited early).
for port in 3000 4650 4700 4800 4820 4821 4900; do
  for pid in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null); do kill "$pid" 2>/dev/null; done
done
# Household boxes (BOX_MODE=local): one detached box agent per box, its own process group.
# Browser runners (BROWSER_MODE=local) are the same kind of detached process, one per read.
for f in ../.box-dev/boxes/*/agent.json ../.box-dev/browser/*/agent.json; do
  [ -f "$f" ] || continue
  pid=$(sed -E 's/.*"pid":([0-9]+).*/\1/' "$f")
  [ -n "$pid" ] && { kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null; }
done
echo "Otie is down."
