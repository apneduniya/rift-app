#!/bin/sh
# Writes PgBouncer's configuration from the environment into /tmp/pgb (a tmpfs, 0700), then runs
# PgBouncer without the secrets in its environment (ADR-0031, deploy/staging/README.md):
#
#   RIFT_APP_DB_PASSWORD   rift_app's password, the only login allowed (userlist and HBA below)
#   DB_TLS_CERT_B64        the server certificate (PEM, base64 on one line), from db-tls.sh
#   DB_TLS_KEY_B64         its private key (PEM, base64 on one line), from db-tls.sh
#   PGB_POOL_SIZE          Postgres connections for all outside clients together (default 10)
#   PGB_MAX_CLIENT_CONN    client connections PgBouncer accepts (default 200)
#
# Only `rift_app`, only over TLS, only to the database `rift`: the HBA file rejects everything
# else, the superuser `rift` included, before a password is asked for. Transaction pooling: every
# client transaction gets a server connection for its duration only, so nothing session-level may
# be relied on (the services set app.user_id with set_config(…, true), per transaction).
set -eu
umask 077

fail() { echo "otie-pgbouncer: $*" >&2; exit 1; }
[ -n "${RIFT_APP_DB_PASSWORD:-}" ] || fail "RIFT_APP_DB_PASSWORD is not set"
case $RIFT_APP_DB_PASSWORD in *[!A-Za-z0-9]*) fail "RIFT_APP_DB_PASSWORD must be letters and digits (gen-keys.sh makes hex)" ;; esac
[ -n "${DB_TLS_CERT_B64:-}" ] || fail "DB_TLS_CERT_B64 is not set (deploy/staging/db-tls.sh)"
[ -n "${DB_TLS_KEY_B64:-}" ] || fail "DB_TLS_KEY_B64 is not set (deploy/staging/db-tls.sh)"
pool=${PGB_POOL_SIZE:-10}
clients=${PGB_MAX_CLIENT_CONN:-200}

dir=/tmp/pgb
mkdir -p "$dir"
printf '%s' "$DB_TLS_CERT_B64" | base64 -d >"$dir/server.crt"
printf '%s' "$DB_TLS_KEY_B64" | base64 -d >"$dir/server.key"
grep -q 'BEGIN CERTIFICATE' "$dir/server.crt" || fail "DB_TLS_CERT_B64 is not a base64 PEM certificate"
grep -q 'PRIVATE KEY' "$dir/server.key" || fail "DB_TLS_KEY_B64 is not a base64 PEM private key"
printf '"rift_app" "%s"\n' "$RIFT_APP_DB_PASSWORD" >"$dir/userlist.txt"

cat >"$dir/hba.conf" <<'HBA'
# TYPE   DATABASE USER     ADDRESS   METHOD
hostssl  rift     rift_app 0.0.0.0/0 scram-sha-256
hostssl  rift     rift_app ::/0      scram-sha-256
HBA

cat >"$dir/pgbouncer.ini" <<INI
[databases]
rift = host=postgres port=5432 dbname=rift

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
unix_socket_dir =
auth_type = hba
auth_hba_file = $dir/hba.conf
auth_file = $dir/userlist.txt
admin_users =
stats_users =

pool_mode = transaction
default_pool_size = $pool
max_db_connections = $pool
min_pool_size = 0
reserve_pool_size = 0
max_client_conn = $clients
; A client waits at most 15 s for a server connection, then gets an error, not a hung function.
query_wait_timeout = 15
; A transaction left open between statements for 15 s is cut, so it can't hold a connection: a
; function frozen or cut off mid-transaction (a cancelled page load) otherwise held one for a
; minute, and a few of those used up the pool. Portal transactions take milliseconds.
idle_transaction_timeout = 15
; Idle client connections close after a minute: a suspended function's sockets don't hold
; max_client_conn slots (the portal's pools close their own idle ones after 10 s anyway).
client_idle_timeout = 60
server_idle_timeout = 60
server_lifetime = 3600
ignore_startup_parameters = extra_float_digits

client_tls_sslmode = require
client_tls_key_file = $dir/server.key
client_tls_cert_file = $dir/server.crt
client_tls_protocols = tlsv1.2,tlsv1.3
; Postgres is on the compose network, which has no route out.
server_tls_sslmode = disable
INI

exec env -u RIFT_APP_DB_PASSWORD -u DB_TLS_CERT_B64 -u DB_TLS_KEY_B64 pgbouncer "$dir/pgbouncer.ini"
