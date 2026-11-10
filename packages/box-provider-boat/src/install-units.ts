// The box's system settings installer, sent into a box whose restore lost them (OT-056). A copy of
// apps/box/deploy/boat/install-units.sh, which the template's bootstrap runs; a test keeps the two
// the same. Edit the .sh file, then this copy.
export const INSTALL_UNITS_SH = `#!/usr/bin/env bash
# The box's system settings outside /opt/rift: Claude Code's managed settings, Codex's system
# config, the egress firewall, the member isolation helper's config and sudoers rule, and the
# agent's systemd unit. Run as root.
# Idempotent. Called by bootstrap.sh when the template is built, and by the box provider on a resume
# that finds them gone (OT-056): on 2026-11-08 Boat brought staging boxes back on a new base image
# whose /etc/systemd/system no longer had rift-box.service or the firewall units (their .wants
# symlinks were still there), with /etc/rift/egress-hosts, /etc/rift/userctl.conf and
# /etc/codex/config.toml gone too. /opt/rift, /home/user and the members' users were kept.
# Usage: install-units.sh [extra egress host]...
#   Extra hosts (the toolhost) are added to /etc/rift/egress-hosts; hosts already there are kept.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
WORKSPACE=/home/user/workspace
HERE=/opt/rift/box/deploy/boat
# Gone until this run finishes: a run that fails part-way must leave no marker, even when the box
# had one from before (the template, or an earlier repair).
rm -f /etc/rift/units-installed

# Claude Code's managed settings (highest precedence over user and project files): Remote Control
# off. While it is connected, a session's transcript is stored at Anthropic and listed at
# claude.ai/code for the account that signed in, so the owner of a plan would see the turns of
# whoever runs on it: a child on a parent's shared plan, or another family (OT-059). Turns run
# headless and it starts only for interactive sessions today; this keeps it off whatever the
# defaults become (https://code.claude.com/docs/en/remote-control).
mkdir -p /etc/claude-code
if [ -s /etc/claude-code/managed-settings.json ]; then
  jq '. + {disableRemoteControl: true, remoteControlAtStartup: false}' \\
    /etc/claude-code/managed-settings.json > /etc/claude-code/managed-settings.json.new
  mv /etc/claude-code/managed-settings.json.new /etc/claude-code/managed-settings.json
else
  echo '{"disableRemoteControl": true, "remoteControlAtStartup": false}' \\
    > /etc/claude-code/managed-settings.json
fi
chmod 644 /etc/claude-code/managed-settings.json

# Codex's system config layer (lowest precedence, read by every \`codex\` the agent starts, including
# the sign-in and health app-servers that get no per-turn \`-c\` flags). Plugins off: otherwise every
# app-server start clones OpenAI's curated plugin repository from github.com into CODEX_HOME/.tmp,
# which the egress allowlist refuses (spike, 2026-10-18). \`features.plugins\` gates that startup sync
# (codex-rs/core-plugins, rust-v0.162.1); the turns set the same keys again (options.ts).
mkdir -p /etc/codex
cat > /etc/codex/config.toml <<'TOML'
[features]
plugins = false
remote_plugin = false
TOML
chmod 644 /etc/codex/config.toml

# Egress allowlist: the extra hosts first, then the installer adds the provider hosts and keeps them.
mkdir -p /etc/rift
touch /etc/rift/egress-hosts
for host in "$@"; do
  [[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "bad host: $host" >&2; exit 1; }
  grep -qxF "$host" /etc/rift/egress-hosts || echo "$host" >> /etc/rift/egress-hosts
done
if [ -f "$HERE/install-firewall.sh" ]; then
  bash "$HERE/install-firewall.sh"
elif [ -f /etc/systemd/system/rift-firewall.service ]; then
  # A bundle from before install-firewall.sh (2026-10-27: otie-box-v3, the trial otie-box-v4) set
  # the firewall up inline in its bootstrap; its units are still there, so keep them as they are.
  echo "no install-firewall.sh in this bundle; keeping the existing firewall units" >&2
else
  # Never bring the agent back without its egress firewall.
  echo "no install-firewall.sh and no firewall units: rebuild this box from a current template" >&2
  exit 1
fi

# Separate system users per member (ADR-0026): the root helper, /etc/rift/userctl.conf and the one
# sudoers rule. The members' users themselves are created by the helper as members sign in.
bash /opt/rift/box/deploy/isolation/install.sh "$WORKSPACE" /opt/rift/cli/bin/claude \\
  /opt/rift/cli/bin/codex /opt/rift/cli/bin:/opt/rift/node/bin:/usr/bin:/bin rift

# The agent's systemd unit.
cat > /etc/systemd/system/rift-box.service <<UNIT
[Unit]
Description=Rift box agent (ADR-0016 §2)
After=rift-firewall.service network-online.target
Requires=rift-firewall.service
ConditionPathExists=/etc/rift/box.env

[Service]
User=rift
Group=rift
EnvironmentFile=/etc/rift/box.env
Environment=WORKSPACE_ROOT=\${WORKSPACE} PORT=4900 BOX_AGENT_HOST=127.0.0.1 NODE_ENV=production
Environment=BOX_ISOLATION=users
Environment=HOME=/var/lib/rift PATH=/opt/rift/cli/bin:/opt/rift/node/bin:/usr/bin:/bin
Environment=WHISPER_BIN=/opt/rift/whisper/bin/whisper-cli WHISPER_MODEL=/opt/rift/whisper/ggml-small.bin WHISPER_FALLBACK_MODEL=/opt/rift/whisper/ggml-base.bin
# As root ("+"): Boat restores /home/user as 0750 on a deploy from the template, which locks
# rift out of the workspace (every request answered 500 until this ran).
ExecStartPre=+/usr/bin/chmod o+x /home/user
ExecStart=/opt/rift/node/bin/node /opt/rift/box/dist/main.js
Restart=always
RestartSec=2
# Separate users per member (ADR-0026): the agent reaches the root helper through sudo, so this
# unit cannot set NoNewPrivileges (the CLIs get it from setpriv instead), and /etc stays writable
# for useradd (ProtectSystem=true: /usr and /boot read-only). Root in this unit's tree keeps only
# what the helper needs: no CAP_NET_ADMIN (the firewall), no CAP_SYS_ADMIN (mounts), no modules.
ProtectSystem=true
CapabilityBoundingSet=CAP_SETUID CAP_SETGID CAP_CHOWN CAP_FOWNER CAP_DAC_OVERRIDE CAP_DAC_READ_SEARCH CAP_KILL CAP_AUDIT_WRITE
# Each member's processes see only their own /proc entries (hidepid).
ProtectProc=invisible
StateDirectory=rift
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable rift-box.service
# Starts the agent only when its token is in place (ConditionPathExists); restart picks up a new unit.
if [ -f /etc/rift/box.env ]; then systemctl restart rift-box.service; fi
# Last, so a run that failed part-way leaves no marker and the provider's check runs it again.
touch /etc/rift/units-installed
`;
