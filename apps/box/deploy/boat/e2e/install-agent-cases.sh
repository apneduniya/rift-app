#!/usr/bin/env bash
# Runs install-agent.sh (ADR-0037) as root through its real paths, inside a throwaway container:
# a fake agent (node, on 127.0.0.1:4900), a stub systemctl, and bundles built here. Run by
# install-agent-e2e.sh; never on a real box.
set -uo pipefail
INSTALLER=/opt/test/install-agent.sh
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }

# The node the agent's idle check uses, and a stub systemctl that runs the current tree's agent.
mkdir -p /opt/rift/node/bin /etc/rift /etc/systemd/system
ln -sf "$(command -v node)" /opt/rift/node/bin/node
cat > /usr/local/bin/systemctl <<'STUB'
#!/usr/bin/env bash
pidf=/run/fake-agent.pid
stop() { if [ -f $pidf ]; then kill "$(cat $pidf)" 2>/dev/null; rm -f $pidf; sleep 0.3; fi; }
case "$1" in
  stop) stop ;;
  restart) stop; [ -f /etc/rift/box.env ] || exit 0
    node /opt/rift/box/dist/main.js >/dev/null 2>&1 & echo $! > $pidf ;;
  *) exit 0 ;;
esac
STUB
chmod +x /usr/local/bin/systemctl

# A bundle: `good` answers on 4900 (with /metrics idle), `bad` never listens; `badunits` has a
# units script that fails after writing the unit file.
bundle() { # name kind
  local d; d=$(mktemp -d)
  mkdir -p "$d/dist" "$d/deploy/boat"
  if [ "$2" = bad ]; then echo 'process.exit(1)' > "$d/dist/main.js"
  else cat > "$d/dist/main.js" <<JS
require("http").createServer((q, r) => r.end(JSON.stringify({ busy: {}, v: "$1" }))).listen(4900, "127.0.0.1");
JS
  fi
  if [ "$2" = badunits ]; then printf '#!/bin/bash\necho %s > /etc/systemd/system/rift-box.service\nexit 1\n' "$1" > "$d/deploy/boat/install-units.sh"
  else printf '#!/bin/bash\necho %s > /etc/systemd/system/rift-box.service\n' "$1" > "$d/deploy/boat/install-units.sh"; fi
  tar -czf "/tmp/$1.tgz" -C "$d" .
  rm -rf "$d"
}
install() { # name → exit code
  cp "/tmp/$1.tgz" "/tmp/run-$1.tgz"
  bash "$INSTALLER" "/tmp/run-$1.tgz" "$(sha256sum "/tmp/$1.tgz" | cut -d' ' -f1)" >/tmp/out 2>&1
  echo $?
}
serving() { node -e 'fetch("http://127.0.0.1:4900/").then(r=>r.json()).then(j=>{console.log(j.v)}).catch(()=>console.log("none"))'; }
token() { echo "BOX_AGENT_TOKEN=$(printf 't%.0s' $(seq 1 30))" > /etc/rift/box.env; }

# The starting point: a proven v0 tree, running on its token.
bundle v0 good; mkdir -p /opt/rift/box; tar -xzf /tmp/v0.tgz -C /opt/rift/box
echo v0hash > /opt/rift/box/VERSION; token; systemctl restart rift-box.service; sleep 0.5

bundle v1 good
check "an update with a token installs, proves and records the new agent" '[ "$(install v1)" = 0 ] && [ "$(serving)" = v1 ] && [ -f /opt/rift/box/VERSION ] && [ ! -f /opt/rift/box/.unproven ] && [ -d /opt/rift/box.prev ]'
v1=$(cat /opt/rift/box/VERSION)

bundle v2 bad
check "an agent that never listens is rolled back to the previous one" '[ "$(install v2)" = 5 ] && [ "$(serving)" = v1 ] && [ "$(cat /opt/rift/box/VERSION)" = "$v1" ]'

bundle v3 badunits
check "a failing units script is rolled back, units and all" '[ "$(install v3)" = 5 ] && [ "$(serving)" = v1 ] && [ "$(cat /etc/systemd/system/rift-box.service)" = v1 ]'

# A new box: no token while installing.
systemctl stop rift-box.service; rm -f /etc/rift/box.env
bundle v4 good
check "a tokenless install leaves the new tree pending and unproven" '[ "$(install v4)" = 0 ] && [ -f /opt/rift/box/VERSION.pending ] && [ -f /opt/rift/box/.unproven ] && [ ! -f /opt/rift/box/VERSION ]'
token; systemctl restart rift-box.service; sleep 0.5
check "--promote proves a pending agent that listens" 'bash "$INSTALLER" --promote >/tmp/out 2>&1 && [ -f /opt/rift/box/VERSION ] && [ ! -f /opt/rift/box/.unproven ] && [ "$(serving)" = v4 ]'
v4=$(cat /opt/rift/box/VERSION)

systemctl stop rift-box.service; rm -f /etc/rift/box.env
bundle v5 bad
install v5 >/dev/null
token; systemctl restart rift-box.service; sleep 0.5
bash "$INSTALLER" --promote >/tmp/out 2>&1; rc=$?
check "--promote rolls back a pending agent that never listens" '[ "$rc" = 5 ] && [ "$(serving)" = v4 ] && [ "$(cat /opt/rift/box/VERSION)" = "$v4" ]'

# Interrupted updates.
rm -rf /opt/rift/box.prev; mv /opt/rift/box /opt/rift/box.prev
check "--recover puts back a tree cut off between its two moves" 'bash "$INSTALLER" --recover >/tmp/out 2>&1 && [ -f /opt/rift/box/VERSION ] && [ "$(serving)" = v4 ]'
cp -a /opt/rift/box /opt/rift/box.prev; rm -f /opt/rift/box/VERSION; touch /opt/rift/box/.unproven
echo broken > /opt/rift/box/dist/main.js
check "--recover replaces an unproven tree with nothing pending by the last proven one" 'bash "$INSTALLER" --recover >/tmp/out 2>&1 && [ -f /opt/rift/box/VERSION ] && [ ! -f /opt/rift/box/.unproven ] && [ "$(serving)" = v4 ]'
check "--recover leaves a whole tree alone" 'bash "$INSTALLER" --recover >/tmp/out 2>&1 && [ "$(cat /opt/rift/box/VERSION)" = "$v4" ]'

# An old template's tree has no units script of its own: a rollback restores the saved copy.
rm -f /opt/rift/box/deploy/boat/install-units.sh; echo v4 > /etc/systemd/system/rift-box.service
bundle v6 badunits
check "a rollback onto a tree with no units script restores the saved system files" '[ "$(install v6)" = 5 ] && [ "$(cat /etc/systemd/system/rift-box.service)" = v4 ] && [ "$(serving)" = v4 ]'

check "a bundle with the wrong hash is refused, nothing moved" 'cp /tmp/v1.tgz /tmp/x.tgz; bash "$INSTALLER" /tmp/x.tgz "$(printf "0%.0s" $(seq 1 64))" >/tmp/out 2>&1; [ $? = 3 ] && [ "$(serving)" = v4 ]'
exit $fail
