#!/usr/bin/env bash
# One-time: generates the staging stack's internal keys and database passwords and writes each to
# Parameter Store as a SecureString under /rift/nonprod/ (.env.example, "[gen-keys]"). Run it as a
# person with ssm:PutParameter (not the instance role), from any machine with the aws CLI v2:
#
#   deploy/staging/gen-keys.sh            # create the missing ones; existing ones are kept
#   deploy/staging/gen-keys.sh --dry-run  # list what it would create
#
# Never prints a value, never passes one on a command line (ps can see those): each value goes
# from openssl into a 0600 file in a private temp folder, the CLI reads it with file://, and the
# folder is deleted on exit. An existing parameter is never overwritten, so a second run cannot
# silently rotate a key: to rotate one, delete it on purpose first (README.md, "Rotate a key").
# Settings: OTIE_SSM_PATH (default /rift/nonprod), AWS_REGION (default ap-southeast-1),
# OTIE_SSM_KMS_KEY (optional KMS key for the SecureStrings; default the account's aws/ssm key).
set -euo pipefail
umask 077

SSM_PATH=${OTIE_SSM_PATH:-/rift/nonprod}
REGION=${AWS_REGION:-ap-southeast-1}
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

# 32 random bytes as 64 hex characters: valid for every key here (≥ 32 chars; hex keys exactly 64)
# and safe inside a postgres:// URL.
KEYS=(
  POSTGRES_PASSWORD
  RIFT_APP_DB_PASSWORD
  CODE_HASH_KEY
  WEB_COOKIE_KEY
  TURN_TOKEN_KEY
  EMAIL_LINK_KEY
  CONNECT_LINK_KEY
  PORTAL_ACTION_KEY
  VAULT_FORM_KEY
  VAULT_TASK_KEY
  WA_SIM_BOT_TOKEN
)

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

kms=()
[ -n "${OTIE_SSM_KMS_KEY:-}" ] && kms=(--key-id "$OTIE_SSM_KMS_KEY")

created=0
kept=0
for key in "${KEYS[@]}"; do
  name="$SSM_PATH/$key"
  if aws ssm get-parameter --region "$REGION" --name "$name" --query Parameter.Name \
    --output text >/dev/null 2>&1; then
    echo "gen-keys: $name exists, kept"
    kept=$((kept + 1))
    continue
  fi
  if [ "$DRY_RUN" = 1 ]; then
    echo "gen-keys: $name would be created"
    continue
  fi
  openssl rand -hex 32 | tr -d '\n' >"$dir/value"
  aws ssm put-parameter --region "$REGION" --name "$name" --type SecureString \
    ${kms[@]+"${kms[@]}"} --value "file://$dir/value" --no-overwrite >/dev/null
  rm -f "$dir/value"
  echo "gen-keys: $name created"
  created=$((created + 1))
done
echo "gen-keys: $created created, $kept kept"
