#!/bin/bash
# Installs the per-member isolation helper (ADR-0026, separate system users per member). Run as
# root. Used by the Boat bootstrap, the Docker image and the Linux isolation test, so all three
# get the same helper, sudoers rule and configuration.
#   install.sh <workspace> <claude bin> <codex bin> <cli PATH> [agent user, default rift]
# Needs: sudo, setpriv (util-linux), useradd/groupadd/userdel (passwd), pkill (procps), jq.
set -euo pipefail
WORKSPACE=${1:?workspace}
CLAUDE_BIN=${2:?claude binary}
CODEX_BIN=${3:?codex binary}
CLI_PATH=${4:?PATH for the CLIs}
AGENT_USER=${5:-rift}
ARG_ROOT=/tmp/rift-args
HERE=$(cd "$(dirname "$0")" && pwd)

for tool in sudo visudo setpriv useradd groupadd userdel groupdel pkill getent sha256sum jq; do
  command -v "$tool" >/dev/null || { echo "install.sh: missing $tool" >&2; exit 1; }
done
id "$AGENT_USER" >/dev/null

install -d -m 755 -o root -g root /opt/rift/bin /etc/rift
install -m 755 -o root -g root "$HERE/rift-userctl" /opt/rift/bin/rift-userctl
cat >/etc/rift/userctl.conf <<CONF
WORKSPACE=$WORKSPACE
AGENT_USER=$AGENT_USER
CLAUDE_BIN=$CLAUDE_BIN
CODEX_BIN=$CODEX_BIN
CLI_PATH=$CLI_PATH
ARG_ROOT=$ARG_ROOT
CONF
chown root:root /etc/rift/userctl.conf
chmod 644 /etc/rift/userctl.conf

# One rule: the agent may run the helper as root, without a password and without a terminal
# (Ubuntu's `Defaults use_pty` would put the CLI on a pty and break its NDJSON pipes). env_keep
# is replaced, not extended, and matches the helper's KEEP_ENV: the turn token reaches Codex
# through the environment, never argv.
cat >/etc/sudoers.d/rift-userctl <<SUDO
Defaults!/opt/rift/bin/rift-userctl !use_pty, !lecture, env_reset, env_keep = "RIFT_TURN_TOKEN CLAUDE_CODE_DISABLE_AUTO_MEMORY CLAUDE_CODE_DISABLE_CLAUDE_MDS DISABLE_AUTOUPDATER ENABLE_TOOL_SEARCH LANG LANGUAGE TZ LC_* HTTPS_PROXY HTTP_PROXY NO_PROXY https_proxy http_proxy no_proxy NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR"
$AGENT_USER ALL=(root) NOPASSWD: /opt/rift/bin/rift-userctl
SUDO
chmod 440 /etc/sudoers.d/rift-userctl
visudo -cf /etc/sudoers.d/rift-userctl >/dev/null
echo "isolation helper installed for $AGENT_USER (workspace $WORKSPACE)"
