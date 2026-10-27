#!/usr/bin/env bash
# Writes the staging env file from AWS SSM Parameter Store, with the instance role:
# every parameter directly under /rift/nonprod/ (SecureStrings decrypted; not subfolders such as
# postgres/, which other tools own) becomes NAME='value', NAME being the last part of the path
# (/rift/nonprod/WEB_COOKIE_KEY → WEB_COOKIE_KEY).
#
#   sudo deploy/staging/fetch-env.sh                       # → /etc/otie/staging.env
#   sudo deploy/staging/fetch-env.sh /path/to/file.env     # elsewhere
#
# Settings: OTIE_SSM_PATH (default /rift/nonprod), AWS_REGION (default ap-southeast-1).
# The file is root:root 0600 and replaced atomically; values are single-quoted so Compose takes
# them literally (no ${…} expansion). Prints parameter names and a count, never a value. Needs the
# aws CLI v2, python3, and ssm:GetParametersByPath on the path (kms.md, "Instance role").
set -euo pipefail
umask 077

OUT=${1:-/etc/otie/staging.env}
SSM_PATH=${OTIE_SSM_PATH:-/rift/nonprod}
REGION=${AWS_REGION:-ap-southeast-1}

if [ "$(id -u)" -ne 0 ]; then
  echo "fetch-env: run as root (the env file is root-only)" >&2
  exit 1
fi
mkdir -p "$(dirname "$OUT")"
tmp=$(mktemp "$(dirname "$OUT")/.staging.env.XXXXXX")
trap 'rm -f "$tmp"' EXIT

# The CLI pages through every result itself. Its JSON goes straight into python on a pipe: values
# are never in a variable, an argument or a file other than the env file.
aws ssm get-parameters-by-path --region "$REGION" --path "$SSM_PATH" \
  --with-decryption --query 'Parameters[].[Name,Value]' --output json |
  python3 -c '
import json, re, sys
out, seen = [], {}
for name, value in json.load(sys.stdin):
    key = name.rsplit("/", 1)[-1]
    if not re.fullmatch(r"[A-Z][A-Z0-9_]*", key):
        sys.exit(f"fetch-env: {name}: the last part must be an env var name (A-Z, 0-9, _)")
    if key in seen:
        sys.exit(f"fetch-env: {key} is set twice ({seen[key]} and {name})")
    if "\x27" in value or "\n" in value:
        sys.exit(f"fetch-env: {name}: single quotes and newlines are not supported in values")
    seen[key] = name
    out.append(f"{key}=\x27{value}\x27")
if not out:
    sys.exit("fetch-env: no parameters found")
with open(sys.argv[1], "w") as f:
    f.write("# Written by deploy/staging/fetch-env.sh from Parameter Store. Do not edit.\n")
    f.write("\n".join(sorted(out)) + "\n")
print(f"fetch-env: {len(out)} parameters: " + " ".join(sorted(seen)), file=sys.stderr)
' "$tmp"

chown root:root "$tmp"
chmod 600 "$tmp"
mv -f "$tmp" "$OUT"
trap - EXIT
echo "fetch-env: wrote $OUT" >&2
