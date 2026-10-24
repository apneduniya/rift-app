# syntax=docker/dockerfile:1
# The vault service (apps/vault; ADR-0017, ADR-0025): the only process holding the vault key.
# Public only for the form posts (`POST /logins`, `POST /checks/code`) on its own origin; `/fill`
# and `/check-code` are for the browser runner on the internal network. Build from the
# repository root:
#   docker build -f apps/vault/Dockerfile -t otie-vault .
# Run (environment from the deploy's env file):
#   docker run --rm --env-file vault.env otie-vault
#
# Environment at run time (never baked in):
#   required  DATABASE_URL (as rift_app), VAULT_FORM_KEY (same as the portal's), VAULT_TASK_KEY
#             (same as the worker's), PUBLIC_URL (the portal: the only redirect and form origin)
#   key       VAULT_KMS_KEY_ID with AWS_REGION (required with NODE_ENV=production; the local
#             VAULT_DEV_KEY only outside it)
#   set here  NODE_ENV=production, PORT=4650, VAULT_HOST=0.0.0.0 (the code's default is 127.0.0.1)
#
# Base: the official Node.js image (Dockerfile MIT; Debian userland), as apps/box/Dockerfile.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/vault-service..." \
 && pnpm turbo run build --filter "@rift/vault-service..." --output-logs=errors-only \
 && pnpm --filter @rift/vault-service deploy --prod --legacy /out \
 && test -f /out/dist/main.js

FROM node:24-bookworm-slim
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin otie
COPY --from=build --chown=root:root /out /opt/otie/vault
WORKDIR /opt/otie/vault
USER otie
ENV NODE_ENV=production \
    PORT=4650 \
    VAULT_HOST=0.0.0.0
EXPOSE 4650
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4650)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
