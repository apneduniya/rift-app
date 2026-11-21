#!/usr/bin/env bash
# Builds every image deploy/staging/compose.yml runs, tagged <tag>, from this checkout:
#   deploy/staging/build-images.sh <tag> [--sim]
#
#   otie-worker, otie-gateway, otie-toolhost, otie-vault, otie-pgbouncer, with --sim also
#   otie-wa-sim. No portal image: the portal runs on Vercel (ADR-0031; apps/web/Dockerfile stays
#   for running it elsewhere). No box image: household boxes run on Boat from the template
#   (BOAT_TEMPLATE, docs/engineering/box-manager.md), but the box agent bundle (ADR-0037) goes to
#   $OTIE_BUNDLE_DIR/<tag>.tgz (default /opt/otie/box-agent) for the worker and gateway to mount.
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

# The box agent bundle (ADR-0037), once, for every service that wakes boxes: <dir>/<tag>.tgz.
BUNDLE_DIR=${OTIE_BUNDLE_DIR:-/opt/otie/box-agent}
echo "build: box agent bundle" >&2
out=$(mktemp -d)
docker build --quiet -f apps/box/deploy/bundle.Dockerfile --output "type=local,dest=$out" \
  ${extra[@]+"${extra[@]}"} . >/dev/null
mkdir -p "$BUNDLE_DIR"
# A compose up before this build may have left a folder at the mount path: replace it.
rm -rf "${BUNDLE_DIR:?}/$TAG.tgz"
install -m 644 "$out/box-agent.tgz" "$BUNDLE_DIR/$TAG.tgz"
rm -rf "$out"
echo "build: box agent $(sha256sum "$BUNDLE_DIR/$TAG.tgz" | cut -c1-12)" >&2

for app in worker gateway toolhost vault; do
  build "otie-$app" "apps/$app/Dockerfile"
done
build otie-pgbouncer deploy/staging/pgbouncer/Dockerfile deploy/staging/pgbouncer
[ "$SIM" = --sim ] && build otie-wa-sim apps/wa-sim/Dockerfile
echo "build: done ($TAG)" >&2
