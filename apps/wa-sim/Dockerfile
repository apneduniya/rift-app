# syntax=docker/dockerfile:1
# The WhatsApp simulator (apps/wa-sim), for a staging stack without the real Otie number
# (deploy/staging/compose.yml, profile `sim`). Fictional +999 people only; never production.
# Build from the repository root:
#   docker build -f apps/wa-sim/Dockerfile -t otie-wa-sim .
# Run:
#   docker run --rm -e WA_SIM_BOT_TOKEN=… -p 127.0.0.1:4800:4800 -v otie-wa-sim:/data otie-wa-sim
#
# Environment at run time: WA_SIM_BOT_TOKEN (the gateway's, never the dev default),
# WA_SIM_RIFT_PHONE (+999…). Set here: WA_SIM_HOST=0.0.0.0, WA_SIM_PORT=4800, WA_SIM_DATA_DIR=/data.
# The server runs from TypeScript with tsx, as `pnpm --filter @rift/wa-sim start` does, so this
# image keeps the dev dependencies; it is a test tool, not a service.
#
# Base: the official Node.js image (Dockerfile MIT; Debian userland), as apps/box/Dockerfile.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/wa-sim..." \
 && pnpm turbo run build --filter "@rift/wa-sim..." --output-logs=errors-only \
 && test -f apps/wa-sim/dist/ui/index.html

FROM node:24-bookworm-slim
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin otie \
 && mkdir -p /data && chown otie:otie /data
COPY --from=build --chown=root:root /src /opt/otie/src
WORKDIR /opt/otie/src/apps/wa-sim
USER otie
ENV NODE_ENV=production \
    WA_SIM_HOST=0.0.0.0 \
    WA_SIM_PORT=4800 \
    WA_SIM_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 4800
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.WA_SIM_PORT||4800)+'/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"]
CMD ["node_modules/.bin/tsx", "src/server/main.ts"]
