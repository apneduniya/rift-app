#!/usr/bin/env bash
# Quick public links for a teammate to test the local stack (docs/engineering/public-dev-testing.md).
#   scripts/dev/tunnel.sh        open trycloudflare.com tunnels to the portal (and the simulator
#                                when WA_DRIVER=sim), point the stack at them and restart it
#   scripts/dev/tunnel.sh stop   close the tunnels and point the stack back at localhost
# Quick tunnels have no access control: anyone with a link can use it while it is open. So a
# public link always turns off the shortcuts that let anyone sign in as anyone (fake Google,
# on-screen email codes); sign-in is by a real emailed code (RESEND_API_KEY).
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f .dev/env.sh ] || { echo "Run pnpm dev:up once first." >&2; exit 1; }
mkdir -p .dev/tunnel

set_env() {
  if grep -q "^export $1=" .dev/env.sh; then
    sed -i.bak "s|^export $1=.*|export $1=$2|" .dev/env.sh && rm -f .dev/env.sh.bak
  else
    echo "export $1=$2" >> .dev/env.sh
  fi
}
stop_tunnels() {
  for f in .dev/tunnel/*.pid; do
    if [ -f "$f" ]; then kill "$(cat "$f")" 2>/dev/null || true; rm -f "$f"; fi
  done
}
restart() { scripts/dev/down.sh >/dev/null; scripts/dev/up.sh; }

if [ "${1:-}" = "stop" ]; then
  stop_tunnels
  set_env PUBLIC_URL http://localhost:3000
  set_env SIGNUP_URL http://localhost:3000/start
  set_env PAGE_BASE_URL http://localhost:3000
  set_env RIFT_WA_SIM_URL http://localhost:4800
  set_env RIFT_DEV_FAKE_GOOGLE 1
  set_env TRUSTED_IP_HEADER ""
  restart
  exit 0
fi

command -v cloudflared >/dev/null || { echo "Install cloudflared: brew install cloudflared" >&2; exit 1; }
# shellcheck disable=SC1091
source .dev/env.sh
[ -n "${RESEND_API_KEY:-}" ] || { echo "Set RESEND_API_KEY and EMAIL_FROM in .dev/env.sh first: a public link signs in by emailed code only." >&2; exit 1; }

open_tunnel() { # name port → prints the public URL
  local log=".dev/tunnel/$1.log"
  : > "$log"
  cloudflared tunnel --no-autoupdate --url "http://localhost:$2" > "$log" 2>&1 &
  echo $! > ".dev/tunnel/$1.pid"
  for _ in $(seq 60); do
    local url
    url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$log" | head -1 || true)
    [ -n "$url" ] && { echo "$url"; return; }
    sleep 1
  done
  echo "cloudflared did not give a URL; see $log" >&2
  exit 1
}

stop_tunnels
web=$(open_tunnel web 3000)
set_env PUBLIC_URL "$web"
set_env SIGNUP_URL "$web/start"
set_env PAGE_BASE_URL "$web"
set_env RIFT_DEV_FAKE_GOOGLE 0
# Rate limits key on the visitor's address, which Cloudflare passes in this header.
set_env TRUSTED_IP_HEADER cf-connecting-ip
if [ "${WA_DRIVER:-sim}" = "sim" ]; then
  sim=$(open_tunnel sim 4800)
  set_env RIFT_WA_SIM_URL "$sim"
fi
restart
echo
echo "Share with your tester:  $web/start"
if [ -n "${sim:-}" ]; then echo "Simulator (chat):        $sim"; fi
echo "Close with: scripts/dev/tunnel.sh stop"
