#!/usr/bin/env bash
# Deploys this checkout to the staging server (deploy/staging/README.md). Safe to run again: each
# step converges, and a failed step stops the deploy with the running containers untouched.
#
#   sudo deploy/staging/deploy.sh                    # fetch env, build, migrate, up
#   sudo deploy/staging/deploy.sh --skip-build       # same, with images already built for the tag
#   sudo OTIE_TAG=<old tag> deploy/staging/deploy.sh --skip-build   # roll back to an older build
#
# 1. fetch-env.sh writes /etc/otie/staging.env from Parameter Store (OTIE_SKIP_FETCH=1 skips it);
# 2. the env file is checked: no development shortcuts, all four KMS keys, the four hostnames,
#    Boat's key, org and template (household boxes run on Boat), and PgBouncer's certificate;
# 3. images are built for the tag (default: the commit, plus -dirty for local changes), or pulled
#    when OTIE_IMAGE_PREFIX names a registry (e.g. 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/);
# 4. migrations run through infra/scripts/migrate.sh (MigrationFailed reaches the alarm);
# 5. Caddy is recreated first (so a changed Caddyfile is served), then `up -d` on the new tag (the
#    gateway stops before its replacement starts), and the script waits for every service to be
#    healthy.
# The deployed tag, the one before it and the profiles are kept in /etc/otie/deployed.env
# (OTIE_TAG, OTIE_PREVIOUS_TAG, COMPOSE_PROFILES), for rollback and the `dc` helper (README.md).
# After a reboot Docker brings the containers back itself (restart: unless-stopped).
set -euo pipefail
cd "$(dirname "$0")/../.."

ENV_FILE=${OTIE_ENV_FILE:-/etc/otie/staging.env}
STATE_FILE=${OTIE_STATE_FILE:-/etc/otie/deployed.env}
SKIP_BUILD=0
for arg in "$@"; do
  case $arg in
    --skip-build) SKIP_BUILD=1 ;;
    *) echo "deploy: unknown argument $arg" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "deploy: run as root (sudo): the env file is root-only" >&2; exit 1; }

# 1. Env file.
[ "${OTIE_SKIP_FETCH:-}" = 1 ] || deploy/staging/fetch-env.sh "$ENV_FILE"

# 2. Refuse what must never run on a public staging host. Names only; values are never printed.
names=$(sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' "$ENV_FILE")
value() { sed -n "s/^$1='\{0,1\}\([^']*\)'\{0,1\}\$/\1/p" "$ENV_FILE" | tail -n 1; }
bad=$(printf '%s\n' "$names" |
  grep -E '^(RIFT_DEV_.*|.*_DEV_KEY|TOOLHOST_DEV_.*|BROWSER_DEV_ORIGINS|WORKER_DEV_PROVIDER|EMAIL_DEV_OUTBOX_DIR|RIFT_ENV|BOAT_API_BASE)$' || true)
if [ -n "$bad" ]; then
  echo "deploy: refusing: development settings in $ENV_FILE: $(echo $bad)" >&2
  exit 1
fi
missing=""
for name in STAGING_WEB_HOST STAGING_VAULT_HOST STAGING_PAGES_HOST STAGING_TOOLS_HOST ALERT_EMAIL \
  RIFT_WHATSAPP_NUMBER RIFT_SUPPORT_EMAIL EMAIL_FROM POSTGRES_PASSWORD RIFT_APP_DB_PASSWORD CODE_HASH_KEY \
  TURN_TOKEN_KEY WA_AUTH_KMS_KEY_ID BOX_SECRET_KMS_KEY_ID VAULT_KMS_KEY_ID SCHOOL_FEED_KMS_KEY_ID \
  BOAT_API_KEY BOAT_ORG BOAT_TEMPLATE DB_TLS_CERT_B64 DB_TLS_KEY_B64; do
  printf '%s\n' "$names" | grep -qx "$name" || missing="$missing $name"
done
[ -z "$missing" ] || { echo "deploy: missing in $ENV_FILE:$missing" >&2; exit 1; }
[ "$(value OTIE_ENV)" != production ] || { echo "deploy: OTIE_ENV=production is not this stack" >&2; exit 1; }
WA_DRIVER=$(value WA_DRIVER)
WA_DRIVER=${WA_DRIVER:-baileys}
if [ "$WA_DRIVER" = baileys ] && [ -z "$(value WA_ALLOWED_SENDERS)" ] && [ "$(value WA_OPEN)" != 1 ]; then
  echo "deploy: WA_DRIVER=baileys needs WA_ALLOWED_SENDERS (the testers' numbers)" >&2
  exit 1
fi
profile=()
[ "$WA_DRIVER" = sim ] && profile=(--profile sim)

# 3. Images.
if [ -z "${OTIE_TAG:-}" ]; then
  # Run as root in a checkout another user owns: say it is safe for these two reads.
  git=(git -c "safe.directory=$PWD")
  OTIE_TAG=$("${git[@]}" rev-parse --short=12 HEAD)
  [ -z "$("${git[@]}" status --porcelain)" ] || OTIE_TAG="$OTIE_TAG-dirty"
fi
export OTIE_TAG
export OTIE_IMAGE_PREFIX=${OTIE_IMAGE_PREFIX:-}
compose=(docker compose -f deploy/staging/compose.yml --env-file "$ENV_FILE" ${profile[@]+"${profile[@]}"})
if [ -n "$OTIE_IMAGE_PREFIX" ]; then
  "${compose[@]}" pull --quiet
elif [ "$SKIP_BUILD" = 0 ]; then
  sim=""
  [ "$WA_DRIVER" = sim ] && sim=--sim
  deploy/staging/build-images.sh "$OTIE_TAG" $sim
fi
# The box agent bundle this release mounts (ADR-0037). Missing (a registry deploy, which ships no
# bundle yet, or a rollback to a tag built before bundles): household boxes keep their agent. Said
# here, not only in the services' logs, so nobody thinks the agents were updated.
bundle="${OTIE_BUNDLE_DIR:-/opt/otie/box-agent}/$OTIE_TAG.tgz"
if [ ! -f "$bundle" ]; then
  echo "deploy: WARNING no box agent bundle at $bundle: household boxes keep their current agent" >&2
  [ -d "$bundle" ] && rmdir "$bundle" 2>/dev/null || true
fi

# 4. Migrations: Postgres first, then the one-shot job through the alarm wrapper.
# Once: the `db` network from before its fixed subnet (pg_hba.conf names PgBouncer's address) can
# only be recreated with the stack down. `down` without -v: the database volume stays.
subnet=$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' otie-staging_db 2>/dev/null || true)
if [ -n "$subnet" ] && [ "$subnet" != 172.30.53.0/24 ]; then
  echo "deploy: the db network is on $subnet, not 172.30.53.0/24: stopping the stack once to recreate it" >&2
  "${compose[@]}" down --remove-orphans
fi
"${compose[@]}" up -d --wait postgres
OTIE_ENV=$(value OTIE_ENV)
OTIE_ENV=${OTIE_ENV:-staging} AWS_REGION=$(value AWS_REGION) \
  infra/scripts/migrate.sh "${compose[@]}" run --rm migrate

# 5. Everything else, then wait for health (Compose's --wait fails the deploy if one never gets there).
previous=$(sed -n 's/^OTIE_TAG=//p' "$STATE_FILE" 2>/dev/null || true)
# A re-run of the same tag keeps the older rollback target.
[ "$previous" != "$OTIE_TAG" ] || previous=$(sed -n 's/^OTIE_PREVIOUS_TAG=//p' "$STATE_FILE")
# Caddy first, recreated rather than reloaded: the Caddyfile is a single-file bind mount, which
# Docker pins to the old inode when `git pull` replaces the file, so a reload would read the old
# config. And before the worker: a school read it starts must find the vault's /fill already
# served, or it fails for good (review bot on #72). Certificates stay in Caddy's data volume.
"${compose[@]}" up -d --force-recreate --no-deps --wait --wait-timeout 60 caddy
"${compose[@]}" up -d --remove-orphans --wait --wait-timeout 300
# Off the simulator, its container goes (a profile's service isn't an orphan); its chats stay in
# the volume for the next switch (whatsapp-mode.sh).
[ "$WA_DRIVER" = sim ] || docker rm -f otie-wa-sim >/dev/null 2>&1 || true
umask 077
profiles=""
[ "$WA_DRIVER" = sim ] && profiles=sim
printf 'OTIE_TAG=%s\nOTIE_PREVIOUS_TAG=%s\nCOMPOSE_PROFILES=%s\n' "$OTIE_TAG" "${previous:-}" "$profiles" >"$STATE_FILE"
"${compose[@]}" ps --format 'table {{.Name}}\t{{.Status}}'
echo "deploy: staging is on $OTIE_TAG (previous: ${previous:-none})"
