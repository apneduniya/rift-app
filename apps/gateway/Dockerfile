# syntax=docker/dockerfile:1
# The WhatsApp gateway (apps/gateway; ADR-0002, ADR-0030): one process per number shard. Build from
# the repository root:
#   docker build -f apps/gateway/Dockerfile -t otie-gateway .
# Run (environment from the deploy's env file; one gateway per number, ever):
#   docker run --rm --env-file gateway.env otie-gateway
# Pair the Otie number once, inside the running container (docs/engineering/whatsapp-live.md):
#   docker exec -it otie-gateway node dist/wa-pair.js --code +<the number being linked>
#   (also dist/wa-unpair.js, dist/wa-resume.js)
#
# Environment at run time (never baked in):
#   required  DATABASE_URL (as rift_app), DBOS_DATABASE_URL, CODE_HASH_KEY
#   whatsapp  WA_DRIVER (sim|baileys), WA_RIFT_NUMBER, WA_ALLOWED_SENDERS / WA_ALLOWED_GROUPS
#             (or WA_OPEN=1 on the dedicated number), WA_SHARD, WA_AUTH_KMS_KEY_ID (or the local
#             WA_AUTH_DEV_KEY), AWS_REGION, OWN_WA_READ, OWN_WA_RETENTION_DAYS;
#             simulator: WA_SIM_URL, WA_SIM_BOT_TOKEN
#   links     SIGNUP_URL, PUBLIC_URL, PAGE_BASE_URL, CONNECT_LINK_KEY, RIFT_SUPPORT_EMAIL
#   boxes     BOX_MODE and the box settings, BOX_WAKE_ON_MESSAGE (docs/engineering/box-manager.md)
#   others    RIFT_ENV, WA_HEALTH_PORT (default 4600, on 127.0.0.1 inside the container)
#   set here  NODE_ENV=production
# State: none on disk. The Baileys creds and Signal keys live encrypted in Postgres (app.wa_auth),
# so the container needs no volume.
#
# Base: the official Node.js image (Dockerfile MIT; Debian userland), as apps/box/Dockerfile.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/gateway..." \
 && pnpm turbo run build --filter "@rift/gateway..." --output-logs=errors-only \
 && pnpm --filter @rift/gateway deploy --prod --legacy /out \
 && test -f /out/dist/main.js && test -f /out/dist/wa-pair.js

FROM node:24-bookworm-slim
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin otie
COPY --from=build --chown=root:root /out /opt/otie/gateway
WORKDIR /opt/otie/gateway
USER otie
ENV NODE_ENV=production
# /health listens on 127.0.0.1 inside the container (never published); the minute probe
# (infra/probe) reads it the same way, with docker exec and the container's own Node.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.WA_HEALTH_PORT||4600)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
