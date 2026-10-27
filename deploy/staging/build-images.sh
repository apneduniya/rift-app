#!/usr/bin/env bash
# Builds every image deploy/staging/compose.yml runs, tagged <tag>, from this checkout:
#   deploy/staging/build-images.sh <tag> [--sim]
#
#   otie-worker, otie-gateway, otie-toolhost, otie-vault, otie-pgbouncer, with --sim also
#   otie-wa-sim. No portal image: the portal runs on Vercel (ADR-0031; apps/web/Dockerfile stays
#   for running it elsewhere). No box image: household boxes run on Boat from the template
#   (BOAT_TEMPLATE, docs/engineering/box-manager.md).
#
# Called by deploy.sh and local-proof.sh. Extra `docker build` flags come from OTIE_BUILD_ARGS.
set -euo pipefail
cd "$(dirname "$0")/../.."

TAG=${1:?usage: build-images.sh <tag> [--sim]}
SIM=${2:-}
read -r -a extra <<<"${OTIE_BUILD_ARGS:-}"

build() { # image dockerfile [context]
  local image=$1 file=$2 context=${3:-.}
  echo "build: $image:$TAG" >&2
  docker build --quiet -f "$file" -t "$image:$TAG" ${extra[@]+"${extra[@]}"} "$context" >/dev/null
}

for app in worker gateway toolhost vault; do
  build "otie-$app" "apps/$app/Dockerfile"
done
build otie-pgbouncer deploy/staging/pgbouncer/Dockerfile deploy/staging/pgbouncer
[ "$SIM" = --sim ] && build otie-wa-sim apps/wa-sim/Dockerfile
echo "build: done ($TAG)" >&2
