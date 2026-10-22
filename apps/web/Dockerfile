# syntax=docker/dockerfile:1
# The portal (apps/web): Next.js 16 standalone output (ADR-0011, ADR-0012 v1 profile). Build from
# the repository root:
#   docker build -f apps/web/Dockerfile --build-arg VAULT_PUBLIC_URL=https://vault.example.com -t otie-web .
# Run (environment from the deploy's env file; see "Environment" below and apps/web/README.md):
#   docker run --rm --env-file web.env -p 127.0.0.1:3000:3000 otie-web
#
# Build arguments (read by `next build`, so baked into the image: one image per environment):
#   VAULT_PUBLIC_URL     the vault service's public origin, added to the CSP `form-action`
#                        (next.config.ts). Leave empty only where the Vault forms aren't used.
# Build secret (never an ARG, so it isn't kept in the image or its history):
#   next_actions_key     optional file with NEXT_SERVER_ACTIONS_ENCRYPTION_KEY (base64 AES key; the
#                        same in every build of one environment), needed once more than one web
#                        container runs: --secret id=next_actions_key,src=./actions.key
#
# Environment at run time (full table in apps/web/README.md, "Environment"); never baked in:
#   required  DATABASE_URL (as rift_app), CODE_HASH_KEY, WEB_COOKIE_KEY, PUBLIC_URL, RIFT_ENV=production
#   sign-in   GOOGLE_CLIENT_ID/_SECRET, MICROSOFT_CLIENT_ID/_SECRET
#   boxes     BOX_MODE and the box settings (docs/engineering/box-manager.md)
#   apps      COMPOSIO_API_KEY, COMPOSIO_AUTH_CONFIG_<TOOLKIT>
#   email     RESEND_API_KEY, EMAIL_FROM, RESEND_WEBHOOK_SECRET, EMAIL_LINK_KEY
#   others    TOOLHOST_URL, PORTAL_ACTION_KEY, VAULT_FORM_KEY, TRUSTED_IP_HEADER (cf-connecting-ip
#             behind Cloudflare), RIFT_WHATSAPP_NUMBER, DBOS_DATABASE_URL
#   set here  NODE_ENV=production, PORT=3000, HOSTNAME=0.0.0.0
#
# Base: the official Node.js image (Dockerfile MIT; Debian userland), as apps/box/Dockerfile.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
ARG VAULT_PUBLIC_URL=""
ENV NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1 \
    VAULT_PUBLIC_URL=${VAULT_PUBLIC_URL}
RUN --mount=type=secret,id=next_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
    pnpm install --frozen-lockfile --filter "@rift/web..." \
 && pnpm turbo run build --filter "@rift/web..." --output-logs=errors-only
# The monorepo standalone layout: server.js under apps/web, static files copied beside it. Fails
# the build if `next build` did not produce standalone output.
RUN set -eux; \
  test -f apps/web/.next/standalone/apps/web/server.js; \
  mkdir -p /out; \
  cp -a apps/web/.next/standalone/. /out/; \
  mkdir -p /out/apps/web/.next; \
  cp -a apps/web/.next/static /out/apps/web/.next/static; \
  cp -a apps/web/public /out/apps/web/public

FROM node:24-bookworm-slim
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin otie
COPY --from=build --chown=root:root /out /opt/otie/web
WORKDIR /opt/otie/web/apps/web
USER otie
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
EXPOSE 3000
# No curl in the slim image: Node's fetch. `/signin` renders without a session; any answer below
# 500 means the server is up.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/signin',{redirect:'manual'}).then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
