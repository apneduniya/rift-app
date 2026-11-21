// The in-place box agent updater (ADR-0037), sent into a box whose agent is older than this
// release's bundle. A copy of apps/box/deploy/boat/install-agent.sh; a test keeps the two the same.
// Edit the .sh file, then this copy.
export const INSTALL_AGENT_SH = `#!/usr/bin/env bash
# Updates the box agent in place (ADR-0037): run as root by the box provider on a create or wake,
# under the same lock as install-units.sh, so a box gets agent fixes without a new template.
#
#   install-agent.sh <bundle.tgz> <sha256 of the bundle> [egress hosts…]
#   install-agent.sh --promote [egress hosts…]
#   install-agent.sh --recover [egress hosts…]
#
# Refuses a bundle whose hash isn't the one asked for. Swaps /opt/rift/box for the new bundle (the
# old one stays as /opt/rift/box.prev), runs the new bundle's install-units.sh (isolation helper,
# sudoers rule, units), restarts the agent when it has its token, and checks it listens again. On
# any failure it puts the previous agent back and exits non-zero; the provider then carries on with
# the old agent. Never touches /home/user (members' sign-ins and folders).
#
# A new tree carries \`.unproven\` until its agent has listened. VERSION is written only then, so an
# install cut short at any point is retried on the next wake, and an unproven tree is never kept
# as box.prev (review bot on #115). With no token yet (a create, or a resume that lost it), the
# install leaves VERSION.pending; once the token helper has started the agent, \`--promote\` checks
# it listens and writes VERSION, or puts the previous agent back.
set -euo pipefail
cur=/opt/rift/box
new=/opt/rift/box.new
prev=/opt/rift/box.prev

# The agent answers on 127.0.0.1:4900 once it's up (its routes need the token; a listening port
# is enough to know it started).
listening() {
  for _ in $(seq 1 30); do
    if (exec 3<>/dev/tcp/127.0.0.1/4900) 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
restart() { if [ -f /etc/rift/box.env ]; then systemctl restart rift-box.service && listening; fi; }

# The system files install-units.sh rewrites, saved before an update rewrites them. A tree from a
# template older than install-units.sh (otie-box-v4) has no units script of its own to put them
# back with, so a rollback restores this copy instead (review bot on #115).
SYSTEM_FILES="/etc/systemd/system/rift-box.service /etc/systemd/system/rift-firewall.service
  /etc/claude-code/managed-settings.json /etc/codex/config.toml /etc/rift/egress-hosts
  /etc/rift/userctl.conf /etc/rift/units-installed /etc/sudoers.d/rift-userctl /opt/rift/bin"
system_backup=/opt/rift/system.prev.tgz
save_system() {
  # Missing files are fine (--ignore-failed-read); any other error (a full disk) must not replace
  # a good backup with a partial one (review bot on #115).
  # shellcheck disable=SC2086
  if ! tar -czf "$system_backup.new" --ignore-failed-read $SYSTEM_FILES 2>/dev/null; then
    rm -f "$system_backup.new"
    return 1
  fi
  mv "$system_backup.new" "$system_backup"
}
# The previous agent's units: from its own script when it has one, else from the saved copy.
restore_units() {
  if [ -f "$cur/deploy/boat/install-units.sh" ]; then
    bash "$cur/deploy/boat/install-units.sh" "$@" || true
  elif [ -f "$system_backup" ]; then
    tar -xzf "$system_backup" -C / || true
    systemctl daemon-reload || true
  fi
}

# Puts the previous agent back with its own units, restarts it, and exits 5.
rollback() {
  echo "update failed, putting the previous agent back" >&2
  if [ -d "$prev" ]; then
    rm -rf "$cur"
    mv "$prev" "$cur"
    restore_units "$@"
    restart || true
  fi
  exit 5
}

# An install cut short after it stopped the agent (a timeout, a box stop, the caller gone) leaves
# no /opt/rift/box, or an unproven tree with nothing pending, and the agent down. The provider runs
# \`--recover\` on a wake that isn't updating, once the update mark has gone stale (review bot on
# #115): put the last proven agent back and start it.
if [ "\${1:-}" = "--recover" ]; then
  shift
  if [ ! -d "$cur" ] && [ -d "$prev" ]; then
    mv "$prev" "$cur"
  elif [ -f "$cur/.unproven" ] && [ ! -f "$cur/VERSION.pending" ] && [ -d "$prev" ]; then
    rm -rf "$cur"
    mv "$prev" "$cur"
  else
    exit 0
  fi
  restore_units "$@"
  restart || true
  echo "box agent recovered from an interrupted update"
  exit 0
fi

if [ "\${1:-}" = "--promote" ]; then
  shift
  [ -f "$cur/VERSION.pending" ] || exit 0
  # The token helper has started the new agent; it counts once it listens, as on any update.
  listening || rollback "$@"
  mv "$cur/VERSION.pending" "$cur/VERSION"
  rm -f "$cur/.unproven"
  echo "box agent now $(cat "$cur/VERSION")"
  exit 0
fi

bundle="\${1:?usage: install-agent.sh <bundle.tgz> <sha256> [hosts…]}"
want="\${2:?usage: install-agent.sh <bundle.tgz> <sha256> [hosts…]}"
shift 2
[[ "$want" =~ ^[0-9a-f]{64}$ ]] || { echo "bad hash" >&2; exit 2; }
got=$(sha256sum "$bundle" | cut -d' ' -f1)
if [ "$got" != "$want" ]; then
  rm -f "$bundle"
  echo "bundle hash mismatch" >&2
  exit 3
fi

rm -rf "$new"
mkdir -p "$new"
# A failed unpack (a full disk) leaves nothing behind for the next wake to trip on (review bot).
if ! tar -xzf "$bundle" -C "$new"; then
  rm -rf "$new"
  rm -f "$bundle"
  echo "bundle unpack failed" >&2
  exit 4
fi
rm -f "$bundle"
if [ ! -f "$new/dist/main.js" ] || [ ! -f "$new/deploy/boat/install-units.sh" ]; then
  rm -rf "$new"
  echo "bundle has no agent" >&2
  exit 4
fi
rm -f "$new/VERSION" "$new/VERSION.pending"
touch "$new/.unproven"
chown -R root:root "$new"
chmod -R u+rwX,go+rX,go-w "$new"

# Never restart the agent under work (review bot on #115): wait until its /metrics shows no turn,
# transcription or sign-in in flight, for up to a minute. Still busy: give up and exit 6, with
# nothing moved; the next wake tries again. An agent that doesn't answer is idle.
idle() {
  [ -f /etc/rift/box.env ] || return 0
  local token
  token=$(sed -n 's/^BOX_AGENT_TOKEN=//p' /etc/rift/box.env)
  for _ in $(seq 1 30); do
    if T="$token" /opt/rift/node/bin/node -e '
      fetch("http://127.0.0.1:4900/metrics", {
        headers: { authorization: "Bearer " + process.env.T },
        signal: AbortSignal.timeout(5000),
      })
        .then((r) => (r.ok ? r.json() : {}))
        .then((j) => {
          const b = j.busy || {};
          process.exit((b.turns || 0) + (b.transcriptions || 0) + (b.signIns || 0) > 0 ? 1 : 0);
        })
        .catch(() => process.exit(0));
    '; then return 0; fi
    sleep 2
  done
  return 1
}

if ! idle; then
  rm -rf "$new"
  echo "agent busy, update postponed" >&2
  exit 6
fi
# Idle: stop it at once, before anything moves, so nothing new is admitted while the files and
# units change. A caller refused now gets a closed port instead of a turn killed mid-way.
# The backup first, while the agent still runs: if it can't be made, nothing has changed yet. Over
# a tree that was never proven, the backup already there is the proven state's: keep it (review
# bot on #115).
if [ -f "$cur/.unproven" ] && [ -f "$system_backup" ]; then
  :
elif ! save_system; then
  rm -rf "$new"
  echo "system backup failed, update postponed" >&2
  exit 7
fi
systemctl stop rift-box.service || true

# A swap cut short between its two moves leaves box.prev and no box: put it back first, so the
# next steps never delete the only agent there is (review bot on #115).
if [ ! -d "$cur" ] && [ -d "$prev" ]; then mv "$prev" "$cur"; fi
# A tree that was never proven (an install cut short, or a promotion that never came) isn't an
# agent to fall back on: put the last proven one back first, so box.prev stays one that worked.
if [ -d "$cur" ] && [ -f "$cur/.unproven" ] && [ -d "$prev" ]; then
  rm -rf "$cur"
  mv "$prev" "$cur"
fi
rm -rf "$prev"
if [ -d "$cur" ]; then mv "$cur" "$prev"; fi
mv "$new" "$cur"
bash "$cur/deploy/boat/install-units.sh" "$@" || rollback "$@"
if [ -f /etc/rift/box.env ]; then
  restart || rollback "$@"
  echo "$want" > "$cur/VERSION"
  rm -f "$cur/.unproven"
  echo "box agent now $want"
else
  echo "$want" > "$cur/VERSION.pending"
  echo "box agent $want installed, starts with its token"
fi
`;
