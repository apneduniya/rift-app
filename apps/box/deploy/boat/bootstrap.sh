#!/usr/bin/env bash
# Builds Rift's household box template inside a fresh Boat sandbox (ADR-0016 §6a). Run as `user`
# (passwordless sudo) after copying the box agent bundle to /tmp/rift-box.tgz (see
# docs/engineering/box-manager.md), then save the sandbox as a named snapshot (the template):
#   POST /named-snapshots {"sandboxId": "<sandbox id>", "name": "otie-box-v<N>"}
# What it sets up:
# - a `rift` system user: the box agent runs as it, never as `user`. Its only sudo right is the
#   isolation helper (deploy/isolation): each member's CLI runs as that member's own Unix user;
# - pinned Node, Claude Code and Codex under /opt/rift (Boat's preinstalled CLIs are not used);
# - /home/user/workspace (Boat snapshots keep /home/user), owned by rift, 0700. A box deployed
#   from the template gets /home/user back as 0750 (spike, 2026-10-18), so the agent's unit makes
#   it traversable again before every start;
# - the egress firewall (install-firewall.sh): rift-firewall at every boot (Boat snapshots don't keep
#   firewall rules) and rift-firewall-refresh every 10 min; rift-box (the agent; starts once
#   /etc/rift/box.env holds its token);
# - /opt/rift/bin/rift-install-token: root helper the box provider calls at create, and again on a
#   resume that finds the token gone (a restore onto another machine brings /etc back without it);
# - voice notes (ADR-0014): whisper.cpp built from its pinned tag, the `small` and `base` models
#   (SHA-256 checked), ffmpeg, and poppler-utils for Claude Code's paged PDF reads.
# Boat facts used: https://docs.boat.dev/hosting/firewall.md (never block `user`: Boat's agent on
# TCP 8911 and its WireGuard tunnel), https://docs.boat.dev/long-running-tasks/always-on-services.md
# (enabled systemd units come back after stop/resume/fork), https://docs.boat.dev/snapshots/whats-saved.md.
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-24.19.0}"
CLAUDE_CODE_VERSION="${CLAUDE_CODE_VERSION:-2.1.296}"
CODEX_VERSION="${CODEX_VERSION:-0.162.1}"
WHISPER_CPP_VERSION="${WHISPER_CPP_VERSION:-v1.9.5}"
WHISPER_SMALL_SHA256=1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b
WHISPER_BASE_SHA256=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe
BUNDLE="${BUNDLE:-/tmp/rift-box.tgz}"
WORKSPACE=/home/user/workspace

[ -f "$BUNDLE" ] || { echo "missing $BUNDLE (pnpm --filter @rift/box deploy …, see runbook)" >&2; exit 1; }

# 1. The unprivileged account. No password, no login shell; its one sudo rule comes in step 6.
id rift >/dev/null 2>&1 || sudo useradd --system --create-home --home-dir /var/lib/rift \
  --shell /usr/sbin/nologin rift

# 2. Pinned Node (official tarball, checksum-verified) and pinned CLIs.
sudo mkdir -p /opt/rift/bin /opt/rift/cli /opt/rift/box /etc/rift
tmp=$(mktemp -d)
curl -fsSLo "$tmp/node.tar.xz" "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"
curl -fsSLo "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
(cd "$tmp" && grep " node-v${NODE_VERSION}-linux-x64.tar.xz\$" SHASUMS256.txt | sed 's/node-v.*$/node.tar.xz/' | sha256sum -c -)
sudo rm -rf /opt/rift/node && sudo mkdir -p /opt/rift/node
sudo tar -xJf "$tmp/node.tar.xz" -C /opt/rift/node --strip-components=1
rm -rf "$tmp"
sudo /opt/rift/node/bin/npm install --global --prefix /opt/rift/cli \
  "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}"
# 2a. Voice notes: ffmpeg, pdftoppm, and whisper.cpp built for any x86-64 host with AVX2 (Boat may
#     resume the template on another host, so no -march=native). Build tools are removed after.
build_only=""
for p in build-essential cmake git; do dpkg -s "$p" >/dev/null 2>&1 || build_only="$build_only $p"; done
sudo apt-get update
sudo apt-get install -y --no-install-recommends ffmpeg poppler-utils libgomp1 jq build-essential cmake git
tmp=$(mktemp -d)
git clone --depth 1 --branch "$WHISPER_CPP_VERSION" https://github.com/ggml-org/whisper.cpp "$tmp/whisper"
cmake -S "$tmp/whisper" -B "$tmp/whisper/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DGGML_NATIVE=OFF -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON \
  -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF
cmake --build "$tmp/whisper/build" -j"$(nproc)" --target whisper-cli
sudo install -D -m 755 "$tmp/whisper/build/bin/whisper-cli" /opt/rift/whisper/bin/whisper-cli
sudo install -D -m 644 "$tmp/whisper/LICENSE" /opt/rift/whisper/LICENSE.whisper.cpp
for m in small base; do
  curl -fL --retry 3 -o "$tmp/ggml-$m.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$m.bin"
done
echo "$WHISPER_SMALL_SHA256  $tmp/ggml-small.bin" | sha256sum -c -
echo "$WHISPER_BASE_SHA256  $tmp/ggml-base.bin" | sha256sum -c -
sudo install -m 644 "$tmp/ggml-small.bin" "$tmp/ggml-base.bin" /opt/rift/whisper/
rm -rf "$tmp"
# Remove only the build tools this script added (Boat's base image may ship some of them).
if [ -n "$build_only" ]; then sudo apt-get purge -y $build_only; fi

# 3. The box agent bundle (pnpm deploy output), owned by root.
sudo rm -rf /opt/rift/box && sudo mkdir -p /opt/rift/box
sudo tar -xzf "$BUNDLE" -C /opt/rift/box
sudo chown -R root:root /opt/rift
# Readable by rift whatever the builder's umask was: a bundle built from a restored turbo cache
# kept 0600 files, and the agent crash-looped on EACCES (live run 2, 2026-10-18). Never writable.
sudo chmod -R u+rwX,go+rX,go-w /opt/rift/box

# 4. The workspace: members' sign-ins and folders. /home/user must be traversable by rift and by
#    the members' users; the workspace and its top folders are 0711 (traverse, never list).
sudo chmod o+x /home/user
sudo mkdir -p "$WORKSPACE"
sudo chown rift:rift "$WORKSPACE"
sudo chmod 711 "$WORKSPACE"

# 5. Token installer: moves the box secret the provider wrote to /tmp into the agent's env file.
sudo tee /opt/rift/bin/rift-install-token >/dev/null <<'SH'
#!/usr/bin/env bash
set -euo pipefail
src="${1:?usage: rift-install-token <file>}"
grep -Eq '^BOX_AGENT_TOKEN=[A-Za-z0-9_-]{24,}$' "$src" || { echo "bad token file" >&2; exit 1; }
install -m 600 -o root -g root "$src" /etc/rift/box.env
rm -f "$src"
# A box deployed from the template restores /etc after systemd has loaded its units.
systemctl daemon-reload
systemctl restart rift-box.service
SH
sudo chmod 755 /opt/rift/bin/rift-install-token

# 6. The system settings outside /opt/rift, from the bundle: Codex's system config, the egress
#    allowlist (guest-side; ADR-0016 §6a accepted risk; hosts already in /etc/rift/egress-hosts, such
#    as Rift's toolhost from runbook step 4, are kept), the members' isolation helper (ADR-0026) and
#    the agent's systemd unit. The box provider runs the same script again on a resume that finds
#    them gone (OT-056).
sudo bash /opt/rift/box/deploy/boat/install-units.sh

echo "Template ready. Remove any test token, then save it as a named snapshot otie-box-v<N>."
