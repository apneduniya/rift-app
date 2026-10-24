# syntax=docker/dockerfile:1
# The worker (apps/worker): DBOS turn queue, sweeps and schedules (ADR-0006), and the box manager's
# turns into household boxes (ADR-0016). Build from the repository root:
#   docker build -f apps/worker/Dockerfile -t otie-worker .
# Run (environment from the deploy's env file; any number of workers may run):
#   docker run --rm --env-file worker.env otie-worker
#
# This image runs turns on Boat (BOX_MODE=boat). It has no box agent or CLIs, so BOX_MODE=local
# does not work in it (local boxes are for `pnpm dev:up`).
#
# Environment at run time (never baked in):
#   required  DATABASE_URL (as rift_app), DBOS_DATABASE_URL, TURN_TOKEN_KEY, TOOLHOST_MCP_URL
#             (what boxes call: https on Boat)
#   optional  TOOLHOST_JOBS_URL (default: /jobs next to TOOLHOST_MCP_URL; the internal toolhost
#             when TOOLHOST_MCP_URL is its public host)
#   boxes     BOX_MODE and the box settings, BOX_CONCURRENCY (docs/engineering/box-manager.md),
#             AWS_REGION with BOX_SECRET_KMS_KEY_ID
#   browser   BROWSER_MODE (off|local|boat) and its settings, VAULT_URL, VAULT_TASK_KEY
#   email     RESEND_API_KEY, EMAIL_FROM, EMAIL_LINK_KEY, PUBLIC_URL (setup reminder emails)
#   others    RIFT_ENV, CONNECT_LINK_KEY, WORKER_CLAUDE_MODEL, SESSION_TAINT_IDLE_MINUTES
#   set here  NODE_ENV=production
#
# Base: the official Node.js image (Dockerfile MIT; Debian userland), as apps/box/Dockerfile.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/worker..." \
 && pnpm turbo run build --filter "@rift/worker..." --output-logs=errors-only \
 && pnpm --filter @rift/worker deploy --prod --legacy /out \
 && test -f /out/dist/main.js

FROM node:24-bookworm-slim
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin otie
COPY --from=build --chown=root:root /out /opt/otie/worker
WORKDIR /opt/otie/worker
USER otie
ENV NODE_ENV=production
# The worker serves no HTTP. Healthy = its main process runs and Postgres (the DBOS queue it lives
# on) accepts a connection; host and port come from DATABASE_URL.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const u=new URL(process.env.DATABASE_URL);require('node:net').connect({host:u.hostname,port:Number(u.port||5432),timeout:3000}).on('connect',()=>process.exit(0)).on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
