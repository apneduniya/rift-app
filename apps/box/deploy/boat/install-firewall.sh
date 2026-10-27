#!/usr/bin/env bash
# Installs the box egress firewall for the rift user and the members' users (ADR-0016 §6a accepted
# risk: guest-side). Run as root. Called by bootstrap.sh; also run on its own to update an existing
# template (deploy/staging/README.md, "On Boat, once", step 4). Idempotent.
# - /etc/rift/egress-hosts: the hosts the CLIs may reach on 443. The provider hosts below are always
#   added; hosts already there (Rift's toolhost, box-manager.md "Building the Boat template" step 4)
#   are kept.
# - /opt/rift/bin/rift-firewall: resolves those hosts and swaps in the RIFT_EGRESS chain.
# - rift-firewall.service: once per boot (Boat snapshots don't keep firewall rules); rift-box
#   Requires= it, so it stays active (RemainAfterExit).
# - rift-firewall-refresh.service, from rift-firewall.timer every 10 minutes: the same script again,
#   so a host that gets DNS later, or a provider whose addresses change, is picked up on a box that
#   stays awake. A separate unit because a timer never re-runs a unit that is still active
#   (systemd.timer(5)), which the boot unit always is.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
id rift >/dev/null 2>&1 || { echo "no rift user (bootstrap.sh step 1)" >&2; exit 1; }

mkdir -p /etc/rift /opt/rift/bin
touch /etc/rift/egress-hosts
for host in api.anthropic.com claude.ai console.anthropic.com platform.claude.com \
  statsig.anthropic.com api.openai.com auth.openai.com chatgpt.com registry.npmjs.org; do
  grep -qxF "$host" /etc/rift/egress-hosts || echo "$host" >> /etc/rift/egress-hosts
done

cat > /opt/rift/bin/rift-firewall <<'SH'
#!/usr/bin/env bash
# Default-deny egress for the rift user and every member's user (uids 70000-79999, from
# rift-userctl): loopback, DNS, and HTTPS to the hosts in /etc/rift/egress-hosts only.
# Never touches `user` (Boat's agent and tunnel run as it).
# Each run builds the whole RIFT_EGRESS chain and swaps it in with one iptables-restore commit, so
# no packet ever meets a half-built chain: never without the final REJECT, never with an allowed
# host's rule missing. A host that doesn't resolve keeps the addresses it had (its rules carry a
# rift-host:<name> comment), or gets none yet; it never fails the run.
set -euo pipefail
exec 9>/run/rift-firewall.lock
flock 9
uid=$(id -u rift)

# Addresses of a host's rules in the current chain ($1 iptables|ip6tables, $2 host).
previous() {
  "$1" -S RIFT_EGRESS 2>/dev/null | awk -v want="rift-host:$2" '{
    d = ""; c = ""
    for (i = 1; i < NF; i++) {
      if ($i == "-d") d = $(i + 1)
      if ($i == "--comment") { c = $(i + 1); gsub(/"/, "", c) }
    }
    if (c == want && d != "") { sub(/\/(32|128)$/, "", d); print d }
  }' | sort -u
}

# The chain as iptables-restore input ($1 iptables|ip6tables).
build() {
  local t=$1 host ips ip
  echo "*filter"
  echo ":RIFT_EGRESS - [0:0]"
  echo "-A RIFT_EGRESS -o lo -j ACCEPT"
  echo "-A RIFT_EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
  echo "-A RIFT_EGRESS -p udp --dport 53 -j ACCEPT"
  echo "-A RIFT_EGRESS -p tcp --dport 53 -j ACCEPT"
  while read -r host; do
    [ -z "$host" ] && continue
    [[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "skipping bad host line" >&2; continue; }
    if [ "$t" = iptables ]; then
      ips=$(getent ahostsv4 "$host" | awk '{print $1}' | sort -u || true)
    else
      # Not the v4-mapped ::ffff: addresses getent gives an A-only host (no NAT64 on Boat, live
      # 2026-10-27): no IPv6 route reaches them, and the IPv4 rule already covers the host.
      ips=$(getent ahostsv6 "$host" | awk '{print $1}' | grep : | grep -vi '^::ffff:' | sort -u || true)
    fi
    [ -n "$ips" ] || ips=$(previous "$t" "$host" || true)
    for ip in $ips; do
      echo "-A RIFT_EGRESS -d $ip -p tcp --dport 443 -m comment --comment rift-host:$host -j ACCEPT"
    done
  done < /etc/rift/egress-hosts
  echo "-A RIFT_EGRESS -j REJECT"
  echo "COMMIT"
}

for t in iptables ip6tables; do
  rules=$(build "$t")
  # --noflush: only RIFT_EGRESS is replaced (declaring it flushes it in the same commit); the rest
  # of the table, Boat's rules included, is left alone.
  "$t-restore" --noflush <<< "$rules"
  for owner in "$uid" 70000-79999; do
    $t -C OUTPUT -m owner --uid-owner "$owner" -j RIFT_EGRESS 2>/dev/null \
      || $t -I OUTPUT 1 -m owner --uid-owner "$owner" -j RIFT_EGRESS
  done
done
SH
chmod 755 /opt/rift/bin/rift-firewall

cat > /etc/systemd/system/rift-firewall.service <<'UNIT'
[Unit]
Description=Rift box egress allowlist for the rift user
After=network-online.target
Wants=network-online.target
Before=rift-box.service

[Service]
Type=oneshot
ExecStart=/opt/rift/bin/rift-firewall
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/rift-firewall-refresh.service <<'UNIT'
[Unit]
Description=Refresh the Rift box egress allowlist (re-resolve its hosts)
After=rift-firewall.service

[Service]
Type=oneshot
ExecStart=/opt/rift/bin/rift-firewall
UNIT
cat > /etc/systemd/system/rift-firewall.timer <<'UNIT'
[Unit]
Description=Refresh the Rift box egress allowlist every 10 minutes

[Timer]
Unit=rift-firewall-refresh.service
OnBootSec=10min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable rift-firewall.service rift-firewall.timer
systemctl start rift-firewall.service
# Apply the host list now. The start above is a no-op when the boot unit is already active
# (RemainAfterExit), so on a running box (an update, or a host appended before a re-run) the new
# hosts would otherwise wait for the next refresh (live, 2026-10-27). Not a restart of the boot
# unit: rift-box Requires= it and would restart too.
systemctl start rift-firewall-refresh.service
# Restart, not start: an already running timer (an older template) must pick up Unit=.
systemctl restart rift-firewall.timer
