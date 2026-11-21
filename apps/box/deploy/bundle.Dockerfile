# The box agent bundle (ADR-0037): the .tgz a household box's agent is updated to in place. Built
# once per deploy by deploy/staging/build-images.sh and shared by every service that wakes boxes,
# so they all name the same version (its SHA-256). Deterministic, so a deploy that doesn't change the
# agent doesn't make every box update: sorted names, fixed times and owners, gzip without a timestamp,
# and without pnpm's .modules.yaml (install metadata with a timestamp, never read at run time).
#
#   docker build -f apps/box/deploy/bundle.Dockerfile --output type=local,dest=<dir> .
FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@rift/box..." \
 && pnpm turbo run build --filter "@rift/box..." --output-logs=errors-only \
 && pnpm --filter @rift/box deploy --prod --legacy /box \
 && rm -rf /box/src \
 && find /box -name "*.test.*" -delete \
 && rm -f /box/node_modules/.modules.yaml \
 && test -f /box/dist/main.js \
 && test -f /box/deploy/boat/install-units.sh \
 && tar --sort=name --mtime="UTC 2020-01-01" --owner=0 --group=0 --numeric-owner -C /box -cf - . \
    | gzip -n > /box-agent.tgz

FROM scratch
COPY --from=build /box-agent.tgz /box-agent.tgz
