# syntax=docker/dockerfile:1
# A service image with household boxes beside it, for BOX_MODE=local on one server (staging).
#
# In local mode the box manager starts each household's box agent as a child process of whichever
# service asks first: the portal (sign-in), the gateway (attachments) or the worker (turns)
# (packages/box-provider-local). So each of the three needs the box agent, the pinned Claude Code
# and Codex CLIs, ffmpeg and whisper.cpp at the same paths. This takes them from the box image
# (apps/box/Dockerfile, unchanged) and adds the built service from its own image on top; no
# Docker socket is involved. Build from the repository root, after the two images it starts from:
#   docker build -f deploy/staging/boxes.Dockerfile \
#     --build-arg BOX_IMAGE=otie-box:<tag> --build-arg APP_IMAGE=otie-worker:<tag> \
#     -t otie-worker-boxes:<tag> .
#
# What it keeps from the box image: user `rift` (uid 10001, the same uid as the service images),
# NODE_ENV=production, WHISPER_* and the box agent at /opt/rift/box/dist/main.js (BOX_AGENT_ENTRY).
# What it does not keep from the service image: CMD, WORKDIR and HEALTHCHECK, so
# deploy/staging/compose.yml sets them per service. The box image's PORT=4900 must be overridden
# for the portal (PORT=3000).
# Box agents started here run with BOX_ISOLATION off: the provider passes them only PATH, LANG,
# TZ, TMPDIR and the WHISPER_* settings. See deploy/staging/README.md, "Security trade-offs".

ARG BOX_IMAGE=otie-box:local
ARG APP_IMAGE
FROM ${APP_IMAGE} AS app

FROM ${BOX_IMAGE}
COPY --from=app --chown=root:root /opt/otie /opt/otie
