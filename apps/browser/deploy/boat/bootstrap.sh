#!/usr/bin/env bash
# Builds Otie's browser VM template (`otie-browser-v1`, ADR-0025) inside a fresh Boat sandbox.
# Driven by apps/browser/deploy/boat/build-template.ts (docs/engineering/box-manager.md, "Browser
# VM template"); run as `user` (passwordless sudo) after the runner bundle is at /tmp/otie-browser.tgz.
# What it sets up:
# - a `rift` system user: the runner and Chromium run as it, never as `user`;
# - pinned Node, the runner bundle (pnpm deploy output) and Playwright's Chromium with its system
#   libraries under /opt/rift (Chromium's own sandbox stays on);
# - egress: default deny for `rift` (loopback and DNS only) at boot. Before each read the runner
#   asks the root helper `rift-browser-egress` (its one sudoers rule) to allow exactly the vault
#   service and that read's portal origins, by host and port; a browsing session (ADR-0033) asks
#   for `--web`: public TCP 80/443, never private or link-local ranges;
# - systemd: rift-browser (the runner, NODE_ENV=production; starts once /etc/rift/box.env holds its
#   token); /opt/rift/bin/rift-install-token, which the Boat box provider calls once per VM.
# Never touches `user`: Boat's agent (TCP 8911) and tunnel run as it
# (https://docs.boat.dev/hosting/firewall.md).
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-24.19.0}"
BUNDLE="${BUNDLE:-/tmp/otie-browser.tgz}"
[ -f "$BUNDLE" ] || { echo "missing $BUNDLE" >&2; exit 1; }

# 1. The unprivileged account.
id rift >/dev/null 2>&1 || sudo useradd --system --create-home --home-dir /var/lib/rift \
  --shell /usr/sbin/nologin rift

# 2. Pinned Node (official tarball, checksum-verified).
sudo mkdir -p /opt/rift/bin /opt/rift/browser /opt/rift/browsers /etc/rift
tmp=$(mktemp -d)
curl -fsSLo "$tmp/node.tar.xz" "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"
curl -fsSLo "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
(cd "$tmp" && grep " node-v${NODE_VERSION}-linux-x64.tar.xz\$" SHASUMS256.txt | sed 's/node-v.*$/node.tar.xz/' | sha256sum -c -)
sudo rm -rf /opt/rift/node && sudo mkdir -p /opt/rift/node
sudo tar -xJf "$tmp/node.tar.xz" -C /opt/rift/node --strip-components=1
rm -rf "$tmp"

# 3. The runner bundle, owned by root; Chromium (the build Playwright pins) and its libraries.
sudo rm -rf /opt/rift/browser && sudo mkdir -p /opt/rift/browser
sudo tar -xzf "$BUNDLE" -C /opt/rift/browser
sudo env PLAYWRIGHT_BROWSERS_PATH=/opt/rift/browsers /opt/rift/node/bin/node \
  /opt/rift/browser/node_modules/playwright/cli.js install --with-deps chromium
sudo chown -R root:root /opt/rift
sudo chmod -R a+rX /opt/rift
# Chromium's sandbox needs unprivileged user namespaces, which Ubuntu 24.04's AppArmor restricts.
# This VM runs one family's reads of one site and nothing else: allow them here.
echo "kernel.apparmor_restrict_unprivileged_userns = 0" | sudo tee /etc/sysctl.d/60-otie-browser.conf >/dev/null
sudo sysctl --system >/dev/null 2>&1 || true

# 4. Egress: default deny for rift; the root helper sets the per-read allowlist.
sudo apt-get install -y --no-install-recommends iptables >/dev/null
sudo tee /opt/rift/bin/rift-browser-egress >/dev/null <<'SH'
#!/usr/bin/env bash
# rift-browser-egress [host:port ...]: the rift user may reach loopback, DNS and exactly these
# targets over TCP; nothing else. No arguments: deny all. Run as root (sudo, one rule).
# rift-browser-egress --web: a browsing session (ADR-0033): public TCP 80 and 443, never private,
# link-local (cloud metadata), carrier-grade NAT or multicast ranges.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
uid=$(id -u rift)
web=0
if [ "${1:-}" = "--web" ]; then
  [ "$#" -eq 1 ] || { echo "--web takes no targets" >&2; exit 2; }
  web=1
  shift
fi
targets=()
for t in "$@"; do
  [[ "$t" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*):([0-9]{1,5})$ ]] \
    || { echo "bad target" >&2; exit 2; }
  port=${BASH_REMATCH[5]}
  [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || { echo "bad port" >&2; exit 2; }
  targets+=("$t")
done
[ "${#targets[@]}" -le 8 ] || { echo "too many targets" >&2; exit 2; }
for ipt in iptables ip6tables; do
  $ipt -N RIFT_EGRESS 2>/dev/null || $ipt -F RIFT_EGRESS
  $ipt -C OUTPUT -m owner --uid-owner "$uid" -j RIFT_EGRESS 2>/dev/null \
    || $ipt -I OUTPUT 1 -m owner --uid-owner "$uid" -j RIFT_EGRESS
  $ipt -A RIFT_EGRESS -o lo -j ACCEPT
  $ipt -A RIFT_EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  $ipt -A RIFT_EGRESS -p udp --dport 53 -j ACCEPT
  $ipt -A RIFT_EGRESS -p tcp --dport 53 -j ACCEPT
done
for t in "${targets[@]}"; do
  host=${t%:*}
  port=${t##*:}
  for ip in $(getent ahostsv4 "$host" | awk '{print $1}' | sort -u); do
    iptables -A RIFT_EGRESS -p tcp --dport "$port" -d "$ip" -j ACCEPT
  done
  for ip in $(getent ahostsv6 "$host" | awk '{print $1}' | grep : | sort -u); do
    ip6tables -A RIFT_EGRESS -p tcp --dport "$port" -d "$ip" -j ACCEPT
  done
done
if [ "$web" = 1 ]; then
  for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 \
    192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3; do
    iptables -A RIFT_EGRESS -d "$net" -j REJECT
  done
  for net in ::1/128 ::ffff:0:0/96 64:ff9b::/96 fc00::/7 fe80::/10 ff00::/8; do
    ip6tables -A RIFT_EGRESS -d "$net" -j REJECT
  done
  for ipt in iptables ip6tables; do
    $ipt -A RIFT_EGRESS -p tcp -m multiport --dports 80,443 -j ACCEPT
  done
fi
iptables -A RIFT_EGRESS -j REJECT
ip6tables -A RIFT_EGRESS -j REJECT
SH
sudo chmod 755 /opt/rift/bin/rift-browser-egress
echo "rift ALL=(root) NOPASSWD: /opt/rift/bin/rift-browser-egress *" | sudo tee /etc/sudoers.d/rift-browser >/dev/null
echo "rift ALL=(root) NOPASSWD: /opt/rift/bin/rift-browser-egress" | sudo tee -a /etc/sudoers.d/rift-browser >/dev/null
sudo chmod 440 /etc/sudoers.d/rift-browser
sudo visudo -cf /etc/sudoers.d/rift-browser

# 5. Token installer (same path and contract as the household box template).
sudo tee /opt/rift/bin/rift-install-token >/dev/null <<'SH'
#!/usr/bin/env bash
set -euo pipefail
src="${1:?usage: rift-install-token <file>}"
grep -Eq '^BOX_AGENT_TOKEN=[A-Za-z0-9_-]{24,}$' "$src" || { echo "bad token file" >&2; exit 1; }
install -m 600 -o root -g root "$src" /etc/rift/box.env
rm -f "$src"
systemctl daemon-reload
systemctl restart rift-browser.service
SH
sudo chmod 755 /opt/rift/bin/rift-install-token

# 6. The runner unit. Egress is denied before it starts; it opens it per read through the helper.
sudo tee /etc/systemd/system/rift-browser.service >/dev/null <<'UNIT'
[Unit]
Description=Otie browser runner (ADR-0025)
After=network-online.target
Wants=network-online.target
ConditionPathExists=/etc/rift/box.env

[Service]
User=rift
Group=rift
EnvironmentFile=/etc/rift/box.env
Environment=PORT=4900 BOX_AGENT_HOST=127.0.0.1 NODE_ENV=production HOME=/var/lib/rift
Environment=PLAYWRIGHT_BROWSERS_PATH=/opt/rift/browsers BROWSER_EGRESS_HELPER=/opt/rift/bin/rift-browser-egress
Environment=PATH=/opt/rift/node/bin:/usr/bin:/bin
ExecStartPre=+/opt/rift/bin/rift-browser-egress
ExecStart=/opt/rift/node/bin/node /opt/rift/browser/dist/main.js
Restart=always
RestartSec=2
ProtectSystem=full
ProtectHome=yes
PrivateTmp=yes
StateDirectory=rift

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable rift-browser.service
echo "Browser template ready. Save it as a named snapshot otie-browser-v<N>."
