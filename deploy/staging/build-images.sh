#!/usr/bin/env bash
# Builds every image deploy/staging/compose.yml runs, tagged <tag>, from this checkout:
#   deploy/staging/build-images.sh <tag> <vault public url> [--sim]
#
#   otie-box, otie-web (VAULT_PUBLIC_URL is in its CSP: one portal image per environment),
#   otie-worker, otie-gateway, otie-toolhost, otie-vault, with --sim also otie-wa-sim; then
#   otie-{web,worker,gateway}-boxes, each service layered onto the box image (boxes.Dockerfile).
#
# Called by deploy.sh and local-proof.sh. Extra `docker build` flags (for example a model mirror
# on a slow link: --build-arg WHISPER_MODEL_URL=…) come from OTIE_BUILD_ARGS.
set -euo pipefail
cd "$(dirname "$0")/../.."

TAG=${1:?usage: build-images.sh <tag> <vault public url> [--sim]}
VAULT_URL=${2:?usage: build-images.sh <tag> <vault public url> [--sim]}
SIM=${3:-}
read -r -a extra <<<"${OTIE_BUILD_ARGS:-}"

build() { # image dockerfile [args…]
  local image=$1 file=$2
  shift 2
  echo "build: $image:$TAG" >&2
  docker build --quiet -f "$file" -t "$image:$TAG" ${extra[@]+"${extra[@]}"} "$@" . >/dev/null
}

build otie-box apps/box/Dockerfile
build otie-web apps/web/Dockerfile --build-arg "VAULT_PUBLIC_URL=$VAULT_URL"
for app in worker gateway toolhost vault; do
  build "otie-$app" "apps/$app/Dockerfile"
done
[ "$SIM" = --sim ] && build otie-wa-sim apps/wa-sim/Dockerfile
for app in web worker gateway; do
  build "otie-$app-boxes" deploy/staging/boxes.Dockerfile \
    --build-arg "BOX_IMAGE=otie-box:$TAG" --build-arg "APP_IMAGE=otie-$app:$TAG"
done
echo "build: done ($TAG)" >&2
