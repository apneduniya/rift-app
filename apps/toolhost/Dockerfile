# syntax=docker/dockerfile:1
# The toolhost (apps/toolhost): the MCP server household boxes call with a turn token, the action
# policy (ADR-0010) and the apps through Composio (ADR-0019). Internal only: never published
# (ADR-0012). Build from the repository root:
#   docker build -f apps/toolhost/Dockerfile -t otie-toolhost .
# Run (environment from the deploy's env file):
#   docker run --rm --env-file toolhost.env otie-toolhost
#
# Environment at run time (never baked in):
#   required  DATABASE_URL (as rift_app), TURN_TOKEN_KEY (same as the worker's)
#   apps      COMPOSIO_API_KEY
#   links     PUBLIC_URL, PAGE_BASE_URL, CONNECT_LINK_KEY, PORTAL_ACTION_KEY (same as the portal's)
#   school    SCHOOL_FEED_KMS_KEY_ID with AWS_REGION (or the local SCHOOL_FEED_DEV_KEY), BROWSER_MODE
#   others    RIFT_ENV, OWN_WA_READ
#   set here  NODE_ENV=production, PORT=4700
#
# Base: the official Node.js image (Dockerfile MIT; Debian userland), as apps/box/Dockerfile.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/toolhost..." \
 && pnpm turbo run build --filter "@rift/toolhost..." --output-logs=errors-only \
 && pnpm --filter @rift/toolhost deploy --prod --legacy /out \
 && test -f /out/dist/main.js

FROM node:24-bookworm-slim
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin otie
COPY --from=build --chown=root:root /out /opt/otie/toolhost
WORKDIR /opt/otie/toolhost
USER otie
ENV NODE_ENV=production \
    PORT=4700
EXPOSE 4700
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4700)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
