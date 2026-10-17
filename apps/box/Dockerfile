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

FROM node:24-bookworm-slim
# Keep in step with PINNED_CLI_VERSIONS in packages/agent-driver/src/core/versions.ts.
ARG CLAUDE_CODE_VERSION=2.1.296
ARG CODEX_VERSION=0.162.1
RUN npm install --global "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force \
 && useradd --create-home --uid 10001 --shell /usr/sbin/nologin rift \
 && mkdir -p /workspace && chown rift:rift /workspace && chmod 700 /workspace
COPY --from=build --chown=root:root /out /opt/rift/box
USER rift
ENV NODE_ENV=production \
    WORKSPACE_ROOT=/workspace \
    BOX_AGENT_HOST=0.0.0.0 \
    PORT=4900
VOLUME ["/workspace"]
EXPOSE 4900
CMD ["node", "/opt/rift/box/dist/main.js"]
