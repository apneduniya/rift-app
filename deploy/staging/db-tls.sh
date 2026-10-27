#!/usr/bin/env bash
# The database endpoint's TLS (ADR-0031): a private CA, and a server certificate for PgBouncer
# signed by it. The portal on Vercel trusts only this CA (DATABASE_CA_PEM) and checks the server's
# IP or name against the certificate (verify-full). Run it on the operator's machine, never on the
# server, with a folder outside the repository:
#
#   deploy/staging/db-tls.sh ~/.otie/db-tls                       # CA (once) + server cert
#   deploy/staging/db-tls.sh ~/.otie/db-tls --ip <server IP> --dns db.heyotie.com
#   deploy/staging/db-tls.sh ~/.otie/db-tls --put                 # also into Parameter Store
#
# The server's public IP (its Elastic IP) goes in the certificate. It comes from --ip, else
# OTIE_DB_HOST, else the String parameter $OTIE_SSM_PATH/DB_PUBLIC_IP; with none of them it stops.
#
#   ca.key      the CA's private key. Stays in this folder (0600), offline; it is needed only to
#               issue the next server certificate. Never on the server, in Parameter Store or in Git.
#   ca.crt      the CA certificate: not secret. Its PEM is the portal's DATABASE_CA_PEM on Vercel.
#   server.key  PgBouncer's key → Parameter Store SecureString /rift/nonprod/DB_TLS_KEY_B64 (base64)
#   server.crt  PgBouncer's certificate → String /rift/nonprod/DB_TLS_CERT_B64 (base64)
#
# The CA is made once and kept; an existing server pair is replaced (renewal: run again, --put,
# then deploy.sh --skip-build). ECDSA P-256; CA 10 years, server 2 years. --put needs the aws CLI
# with ssm:PutParameter (a person, as gen-keys.sh), AWS_REGION (default ap-southeast-1) and
# OTIE_SSM_PATH (default /rift/nonprod); AWS (default aws) is the CLI to run, e.g. a profile
# wrapper. Values never go on a command line (file://).
set -euo pipefail
umask 077

usage() { echo "usage: db-tls.sh <folder outside the repo> [--ip <addr>]… [--dns <name>]… [--put]" >&2; exit 2; }
[ $# -ge 1 ] || usage
dir=$1
shift
ips=()
names=()
put=0
while [ $# -gt 0 ]; do
  case $1 in
    --ip) ips+=("${2:?}"); shift 2 ;;
    --dns) names+=("${2:?}"); shift 2 ;;
    --put) put=1; shift ;;
    *) usage ;;
  esac
done
ssm=${OTIE_SSM_PATH:-/rift/nonprod}
region=${AWS_REGION:-ap-southeast-1}
AWS=${AWS:-aws}
if [ ${#ips[@]} -eq 0 ] && [ -n "${OTIE_DB_HOST:-}" ]; then ips=("$OTIE_DB_HOST"); fi
if [ ${#ips[@]} -eq 0 ]; then
  ip=$("$AWS" ssm get-parameter --region "$region" --name "$ssm/DB_PUBLIC_IP" \
    --query Parameter.Value --output text 2>/dev/null) || ip=""
  [ -n "$ip" ] && [ "$ip" != None ] || {
    echo "db-tls: no server IP: pass --ip <server IP>, set OTIE_DB_HOST, or create the String parameter $ssm/DB_PUBLIC_IP" >&2
    exit 1
  }
  ips=("$ip")
fi
[ ${#names[@]} -gt 0 ] || names=(db.heyotie.com)

repo=$(cd "$(dirname "$0")/../.." && pwd -P)
inside() { case "$1/" in "$repo"/* | "$(cd "$repo" && pwd -L)"/*) return 0 ;; esac; return 1; }
case $dir in /*) ;; *) dir=$PWD/$dir ;; esac
if inside "$dir"; then echo "db-tls: $dir is inside the repository; use a folder outside it" >&2; exit 1; fi
mkdir -p "$dir"
chmod 700 "$dir"
dir=$(cd "$dir" && pwd -P)
if inside "$dir"; then echo "db-tls: $dir is inside the repository; use a folder outside it" >&2; exit 1; fi

if [ ! -f "$dir/ca.key" ]; then
  openssl ecparam -name prime256v1 -genkey -noout -out "$dir/ca.key"
  openssl req -x509 -new -key "$dir/ca.key" -sha256 -days 3650 -subj "/O=Otie/CN=Otie database CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" -out "$dir/ca.crt"
  echo "db-tls: new CA in $dir (keep ca.key offline)" >&2
else
  echo "db-tls: using the CA in $dir" >&2
fi

san=""
for ip in "${ips[@]}"; do san="$san,IP:$ip"; done
for name in "${names[@]}"; do san="$san,DNS:$name"; done
san=${san#,}
openssl ecparam -name prime256v1 -genkey -noout -out "$dir/server.key"
openssl req -new -key "$dir/server.key" -subj "/O=Otie/CN=${names[0]}" -out "$dir/server.csr"
printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' \
  "$san" >"$dir/server.ext"
openssl x509 -req -in "$dir/server.csr" -CA "$dir/ca.crt" -CAkey "$dir/ca.key" -CAcreateserial \
  -days 730 -sha256 -extfile "$dir/server.ext" -out "$dir/server.crt" 2>/dev/null
rm -f "$dir/server.csr" "$dir/server.ext"
openssl verify -CAfile "$dir/ca.crt" "$dir/server.crt" >/dev/null
openssl base64 -A -in "$dir/server.crt" >"$dir/server.crt.b64"
openssl base64 -A -in "$dir/server.key" >"$dir/server.key.b64"
echo "db-tls: server certificate for $san, valid until $(openssl x509 -noout -enddate -in "$dir/server.crt" | cut -d= -f2)" >&2

if [ "$put" = 1 ]; then
  "$AWS" ssm put-parameter --region "$region" --overwrite --type SecureString \
    --name "$ssm/DB_TLS_KEY_B64" --value "file://$dir/server.key.b64" >/dev/null
  "$AWS" ssm put-parameter --region "$region" --overwrite --type String \
    --name "$ssm/DB_TLS_CERT_B64" --value "file://$dir/server.crt.b64" >/dev/null
  echo "db-tls: $ssm/DB_TLS_KEY_B64 and $ssm/DB_TLS_CERT_B64 written" >&2
fi
echo "db-tls: the portal's DATABASE_CA_PEM is $dir/ca.crt" >&2
