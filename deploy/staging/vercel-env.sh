#!/usr/bin/env bash
# Copies the portal's environment into its Vercel project (ADR-0031; the table in README.md,
# "The portal on Vercel"), from Parameter Store, which stays the source of every shared value.
# Run it as a person, from the repository root, with the project linked (vercel.md, step 4):
#
#   deploy/staging/vercel-env.sh <CA file> <role ARN> [--dry-run]
#   VERCEL=vercel-otie AWS=aws-otie deploy/staging/vercel-env.sh ~/.otie/db-tls/ca.crt \
#     arn:aws:iam::111122223333:role/otie-portal-vercel
#
# Writes the Production environment only (vercel.md: previews get no database or keys). Values
# never go on a command line or to the terminal: Parameter Store's JSON goes on a pipe into python,
# which writes one 0600 file per variable in a private temp folder, and each file is the stdin of
# `vercel env add … --force` (sensitive by default on Production). The folder is deleted on exit.
# Settings: OTIE_SSM_PATH (default /rift/nonprod), AWS_REGION (default ap-southeast-1),
# OTIE_DB_HOST (default: the String parameter $OTIE_SSM_PATH/DB_PUBLIC_IP, the server's Elastic IP,
# which the certificate names; with neither it stops), VERCEL (default vercel), AWS (default aws):
# the CLIs to run, e.g. profile wrappers.
# Rerun it after rotating a value, then redeploy the portal (`vercel deploy --prod` or a push).
set -euo pipefail
umask 077

ca=${1:?usage: vercel-env.sh <CA file> <role ARN> [--dry-run]}
role=${2:?usage: vercel-env.sh <CA file> <role ARN> [--dry-run]}
dry=${3:-}
grep -q 'BEGIN CERTIFICATE' "$ca" || { echo "vercel-env: $ca is not a PEM certificate" >&2; exit 1; }
case $role in arn:aws:iam::*:role/*) ;; *) echo "vercel-env: $role is not an IAM role ARN" >&2; exit 1 ;; esac
SSM_PATH=${OTIE_SSM_PATH:-/rift/nonprod}
REGION=${AWS_REGION:-ap-southeast-1}
DB_HOST=${OTIE_DB_HOST:-}
VERCEL=${VERCEL:-vercel}
AWS=${AWS:-aws}

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

# Copied as they are (absent optional ones are skipped).
copy="RIFT_WHATSAPP_NUMBER CODE_HASH_KEY WEB_COOKIE_KEY EMAIL_LINK_KEY CONNECT_LINK_KEY
PORTAL_ACTION_KEY VAULT_FORM_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_ID
MICROSOFT_CLIENT_SECRET COMPOSIO_API_KEY RESEND_API_KEY RESEND_WEBHOOK_SECRET EMAIL_FROM
BOX_SECRET_KMS_KEY_ID SCHOOL_FEED_KMS_KEY_ID BOAT_API_KEY BOAT_ORG BOAT_TEMPLATE
BOAT_STARTS_PER_DAY BOAT_POLL_MS BOAT_LARGE_TYPE BOX_MIN_CLASS BOX_MAX_CLASS
BOX_MONTHLY_BUDGET_USD BOX_WARM_ACTIVE_MIN BOX_WARM_QUIET_MIN BOX_WARM_NIGHT_MIN
BOX_WARM_NIGHT_HOURS OWN_WA_READ RIFT_WA_SIM_URL"

"$AWS" ssm get-parameters-by-path --region "$REGION" --path "$SSM_PATH" \
  --with-decryption --query 'Parameters[].[Name,Value]' --output json |
  SSM_PATH=$SSM_PATH python3 -c '
import json, os, re, sys
out, copy, db_host = sys.argv[1], sys.argv[2].split(), sys.argv[3]
params = {name.rsplit("/", 1)[-1]: value for name, value in json.load(sys.stdin)}
def put(name, value):
    with open(os.path.join(out, name), "w") as f:
        f.write(value)
for name in copy:
    if params.get(name):
        put(name, params[name])
for name in params:
    if re.fullmatch(r"COMPOSIO_AUTH_CONFIG_[A-Z0-9_]+", name) and params[name]:
        put(name, params[name])
need = ["RIFT_APP_DB_PASSWORD", "STAGING_WEB_HOST", "STAGING_PAGES_HOST", "STAGING_VAULT_HOST",
        "STAGING_TOOLS_HOST", "BOX_SECRET_KMS_KEY_ID", "SCHOOL_FEED_KMS_KEY_ID", "BOAT_API_KEY",
        "BOAT_ORG", "BOAT_TEMPLATE", "CODE_HASH_KEY", "WEB_COOKIE_KEY", "RIFT_WHATSAPP_NUMBER"]
missing = [n for n in need if not params.get(n)]
if missing:
    sys.exit("vercel-env: missing in Parameter Store: " + " ".join(missing))
db_host = db_host or params.get("DB_PUBLIC_IP", "")
if not db_host:
    sys.exit("vercel-env: no server IP: set OTIE_DB_HOST or create the String parameter "
             + os.environ["SSM_PATH"] + "/DB_PUBLIC_IP")
pw = params["RIFT_APP_DB_PASSWORD"]
if not re.fullmatch(r"[A-Za-z0-9]+", pw):
    sys.exit("vercel-env: RIFT_APP_DB_PASSWORD must be letters and digits (it goes in a URL)")
url = f"postgres://rift_app:{pw}@{db_host}:6432/rift"
put("DATABASE_URL", url)
put("DBOS_DATABASE_URL", url)
put("PUBLIC_URL", "https://" + params["STAGING_WEB_HOST"])
put("PAGE_BASE_URL", "https://" + params["STAGING_PAGES_HOST"])
put("VAULT_PUBLIC_URL", "https://" + params["STAGING_VAULT_HOST"])
put("TOOLHOST_URL", "https://" + params["STAGING_TOOLS_HOST"])
put("BOAT_EGRESS_HOSTS", params["STAGING_TOOLS_HOST"])
put("RIFT_ENV", params.get("OTIE_ENV") or "staging")
put("AWS_REGION", params.get("AWS_REGION") or "ap-southeast-1")
' "$dir" "$copy" "$DB_HOST"

printf '%s' boat >"$dir/BOX_MODE"
printf '%s' x-real-ip >"$dir/TRUSTED_IP_HEADER"
printf '%s' "$role" >"$dir/AWS_ROLE_ARN"
cp "$ca" "$dir/DATABASE_CA_PEM"

for file in "$dir"/*; do
  name=$(basename "$file")
  if [ "$dry" = --dry-run ]; then
    echo "vercel-env: would set $name"
  else
    "$VERCEL" env add "$name" production --force --yes <"$file" >/dev/null
    echo "vercel-env: set $name"
  fi
done
echo "vercel-env: $(find "$dir" -type f | wc -l | tr -d ' ') variables; redeploy the portal to use them" >&2
