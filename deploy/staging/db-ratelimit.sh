#!/usr/bin/env bash
# Per-address limit on new connections to PgBouncer's public port (ADR-0031, "Consequences").
# The port is open to the internet because Vercel has no fixed outbound addresses; this caps what
# one address can open, so a flood from one source cannot use up max_client_conn. Vercel's
# functions come from many addresses and their pools reuse connections, so normal traffic stays
# far below the limit.
#
# Published container ports bypass the host's INPUT chain, so the rule goes in DOCKER-USER, which
# Docker keeps and runs first. Safe to run again: it replaces its own rule. Runs at boot from
# otie-db-ratelimit.service (README.md, "On the server, once"); after Docker, which (re)creates
# DOCKER-USER.
#
#   sudo deploy/staging/db-ratelimit.sh            # apply
#   sudo deploy/staging/db-ratelimit.sh --remove   # take it off
#
# Settings: OTIE_DB_PORT (default 6432), OTIE_DB_NEW_PER_MIN (default 60), OTIE_DB_BURST (120).
set -euo pipefail

PORT=${OTIE_DB_PORT:-6432}
RATE=${OTIE_DB_NEW_PER_MIN:-60}
BURST=${OTIE_DB_BURST:-120}
TAG=otie-db-ratelimit

for ipt in iptables ip6tables; do
  command -v "$ipt" >/dev/null || continue
  "$ipt" -nL DOCKER-USER >/dev/null 2>&1 || continue
  while rule=$("$ipt" -S DOCKER-USER | grep -m1 -- "--comment $TAG"); do
    eval "$ipt -D ${rule#-A }"
  done
  [ "${1:-}" = --remove ] && continue
  "$ipt" -I DOCKER-USER -p tcp -m conntrack --ctstate NEW --ctorigdstport "$PORT" \
    -m hashlimit --hashlimit-mode srcip --hashlimit-above "$RATE/minute" \
    --hashlimit-burst "$BURST" --hashlimit-name "$TAG" \
    -m comment --comment "$TAG" -j DROP
  echo "db-ratelimit: $ipt: new connections to $PORT above $RATE/min (burst $BURST) per address are dropped"
done
