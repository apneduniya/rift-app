# syntax=docker/dockerfile:1
# The household box image (ADR-0016 §2a): the box agent plus the pinned, unmodified Claude Code and
# Codex CLIs. Build from the repository root:
#   docker build -f apps/box/Dockerfile -t rift-box .
# Run (one container per household box; sign-ins and member folders live in the volume):
#   docker run --rm -e BOX_AGENT_TOKEN=… -p 127.0.0.1:4910:4900 -v rift-box-1:/workspace rift-box
# Base: the official Node.js image (Dockerfile MIT; Debian userland). The CLIs are installed from
# npm at build time, never copied into this repository: Claude Code under Anthropic's commercial
# terms (unmodified, ADR-0016), Codex under Apache-2.0. Boat does not run Docker images as
# sandboxes; its template is built by deploy/boat/bootstrap.sh from the same pieces.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/box..." \
 && pnpm --filter "@rift/box..." build \
 && pnpm --filter @rift/box deploy --prod --legacy /out

# Voice notes (ADR-0014 as built): whisper.cpp (MIT) built from its pinned release tag, and the
# multilingual `small` model plus the `base` fallback, checked against their SHA-256
# (same pins as scripts/dev/whisper.sh and deploy/boat/bootstrap.sh).
FROM debian:bookworm-slim AS whisper
ARG WHISPER_CPP_VERSION=v1.9.5
ARG WHISPER_SMALL_SHA256=1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b
ARG WHISPER_BASE_SHA256=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe
# Where the two model files are fetched from. A mirror is safe: the SHA-256 pins above still apply
# (e.g. a local folder served over HTTP on a slow link: --build-arg WHISPER_MODEL_URL=http://…).
ARG WHISPER_MODEL_URL=https://huggingface.co/ggerganov/whisper.cpp/resolve/main
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
# Portable CPU build (no -march=native): the image may run on other hosts than it was built on.
# x86-64 keeps AVX2/FMA/F16C, which every current cloud CPU has.
RUN set -eux; \
  git clone --depth 1 --branch "${WHISPER_CPP_VERSION}" https://github.com/ggml-org/whisper.cpp /src; \
  cpu=""; [ "$(uname -m)" = x86_64 ] && cpu="-DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON"; \
  cmake -S /src -B /src/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DGGML_NATIVE=OFF $cpu -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF; \
  cmake --build /src/build -j"$(nproc)" --target whisper-cli; \
  install -D -m 755 /src/build/bin/whisper-cli /out/bin/whisper-cli; \
  install -D -m 644 /src/LICENSE /out/LICENSE.whisper.cpp
RUN set -eux; \
  for m in small base; do \
    curl -fL --retry 3 -o "/out/ggml-$m.bin" "${WHISPER_MODEL_URL}/ggml-$m.bin"; \
  done; \
  echo "${WHISPER_SMALL_SHA256}  /out/ggml-small.bin" | sha256sum -c -; \
  echo "${WHISPER_BASE_SHA256}  /out/ggml-base.bin" | sha256sum -c -

FROM node:24-bookworm-slim
# Keep in step with PINNED_CLI_VERSIONS in packages/agent-driver/src/core/versions.ts.
ARG CLAUDE_CODE_VERSION=2.1.296
ARG CODEX_VERSION=0.162.1
# ffmpeg turns voice notes into WAV for whisper; poppler-utils (pdftoppm) lets Claude Code read PDFs
# over 10 pages in page ranges. Both run as separate programs (Debian packages, GPL builds: invoked,
# never linked; ADR-0014 as built). libgomp1: whisper.cpp's OpenMP threads. /etc/codex/config.toml
# turns Codex plugins off, so no app-server start syncs plugins from github.com (see bootstrap.sh).
# sudo, procps, jq: the per-member isolation helper (ADR-0026, deploy/isolation), installed below with
# the same script as the Boat template. Run the container without `no-new-privileges`, or sudo
# cannot start a member's CLI.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg poppler-utils libgomp1 sudo procps jq \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force \
 && mkdir -p /etc/codex \
 && printf '[features]\nplugins = false\nremote_plugin = false\n' > /etc/codex/config.toml \
 && useradd --create-home --uid 10001 --shell /usr/sbin/nologin rift \
 && mkdir -p /workspace && chown rift:rift /workspace && chmod 711 /workspace
COPY --from=build --chown=root:root /out /opt/rift/box
COPY --from=whisper --chown=root:root /out /opt/whisper
RUN bash /opt/rift/box/deploy/isolation/install.sh /workspace /usr/local/bin/claude \
      /usr/local/bin/codex /usr/local/bin:/usr/bin:/bin rift
USER rift
ENV NODE_ENV=production \
    BOX_ISOLATION=users \
    WHISPER_BIN=/opt/whisper/bin/whisper-cli \
    WHISPER_MODEL=/opt/whisper/ggml-small.bin \
    WHISPER_FALLBACK_MODEL=/opt/whisper/ggml-base.bin \
    WORKSPACE_ROOT=/workspace \
    BOX_AGENT_HOST=0.0.0.0 \
    PORT=4900
VOLUME ["/workspace"]
EXPOSE 4900
CMD ["node", "/opt/rift/box/dist/main.js"]
