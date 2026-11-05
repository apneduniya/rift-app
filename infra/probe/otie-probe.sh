#!/usr/bin/env bash
# The minute probe on the v1 server (ADR-0012; docs/engineering/ops-runbook.md, "Alerting").
# Run by infra/probe/otie-probe.timer every minute as a user in the `docker` group whose instance
# role may call cloudwatch:PutMetricData. It reads, publishes one PutMetricData call to the
# Otie/<env> namespace, and changes nothing:
#
#   GatewayHealthy    1 when the gateway's /health answers (inside its container: it listens on
#                     127.0.0.1 there, never published)
#   GatewayConnected  /health `connected` (the Otie number's socket); 0 when unhealthy
#   OwnWaSessions     /health `ownWhatsApp.sessions` (linked-phone sessions, ADR-0030); 0 when off
#   GatewayMemoryMiB  the gateway container's memory (docker stats)
#   ToolhostHealthy   1 when the toolhost's /health answers
#   BoxStartFailures  turns in the last minute that failed because the box would not start
#                     (turns.outcome errorCode box_provider, box_unhealthy or box_error)
#   PeopleSeeingErrors people who got one of the worker's "couldn't finish" replies (`<turn>:note`
#                     or `<turn>:no_reply` in the outbox) twice or more in the last hour (OT-049: found only because a tester
#                     told us)
#   StuckTurns        turns still assembling, dispatched or running 30 minutes after their last
#                     update, among those updated in the last day: the person got no answer
#
# Numbers only: no ids, names or message text leave the server.
#
#   OTIE_ENV=prod infra/probe/otie-probe.sh             # publish
#   OTIE_ENV=prod PROBE_DRY_RUN=1 infra/probe/otie-probe.sh   # print the metric JSON instead
#
# Settings (environment; the defaults assume containers named otie-<service>):
#   OTIE_ENV (required: staging|prod), AWS_REGION (ap-southeast-1),
#   GATEWAY_CONTAINER (otie-gateway), GATEWAY_HEALTH_PORT (4600),
#   TOOLHOST_CONTAINER (otie-toolhost), TOOLHOST_PORT (4700),
#   POSTGRES_CONTAINER (otie-postgres), POSTGRES_USER (rift), POSTGRES_DB (rift)
set -uo pipefail

ENVIRONMENT=${OTIE_ENV:?set OTIE_ENV to staging or prod}
REGION=${AWS_REGION:-ap-southeast-1}
GATEWAY=${GATEWAY_CONTAINER:-otie-gateway}
GATEWAY_PORT=${GATEWAY_HEALTH_PORT:-4600}
TOOLHOST=${TOOLHOST_CONTAINER:-otie-toolhost}
TOOLHOST_PORT=${TOOLHOST_PORT:-4700}
POSTGRES=${POSTGRES_CONTAINER:-otie-postgres}
PG_USER=${POSTGRES_USER:-rift}
PG_DB=${POSTGRES_DB:-rift}

# GET a local /health inside a container with its own Node (the images have no curl). Prints the
# body on a 200 within 5 s, nothing otherwise.
health() { # container port
  timeout 10 docker exec "$1" node -e "
    fetch('http://127.0.0.1:$2/health', { signal: AbortSignal.timeout(5000) })
      .then(async (r) => { if (r.ok) process.stdout.write(await r.text()); else process.exit(1); })
      .catch(() => process.exit(1));" 2>/dev/null
}

# A field of the gateway's /health JSON, as a number: true → 1, false/null/missing → 0.
field() { # json path
  printf '%s' "$1" | timeout 10 docker exec -i "$GATEWAY" node -e "
    let s = ''; process.stdin.on('data', (d) => (s += d)).on('end', () => {
      let v; try { v = '$2'.split('.').reduce((o, k) => (o == null ? o : o[k]), JSON.parse(s)); } catch {}
      process.stdout.write(String(v === true ? 1 : typeof v === 'number' ? v : 0));
    });" 2>/dev/null || printf 0
}

# docker stats MemUsage ("123.4MiB / 3.8GiB") → MiB, rounded.
memory_mib() { # container
  local usage
  usage=$(timeout 15 docker stats --no-stream --format '{{.MemUsage}}' "$1" 2>/dev/null) || {
    printf ''
    return
  }
  printf '%s' "${usage%% /*}" | awk '
    /GiB$/ { sub(/GiB$/, ""); printf "%d", $0 * 1024; exit }
    /MiB$/ { sub(/MiB$/, ""); printf "%d", $0; exit }
    /KiB$/ { sub(/KiB$/, ""); printf "%d", $0 / 1024; exit }
    /B$/   { sub(/B$/, "");   printf "%d", $0 / 1048576; exit }'
}

box_failures() {
  timeout 15 docker exec "$POSTGRES" psql -qtAX -U "$PG_USER" -d "$PG_DB" -c "
    select count(*) from app.turns
    where status = 'failed'
      and outcome->>'errorCode' in ('box_provider', 'box_unhealthy', 'box_error')
      and updated_at >= now() - interval '1 minute'" 2>/dev/null | tr -d '[:space:]'
}

people_seeing_errors() {
  timeout 15 docker exec "$POSTGRES" psql -qtAX -U "$PG_USER" -d "$PG_DB" -c "
    select count(*) from (
      select user_id from app.outbox_messages
      where (idempotency_key like '%:note' or idempotency_key like '%:no_reply')
        and created_at >= now() - interval '1 hour'
      group by user_id having count(*) >= 2) x" 2>/dev/null | tr -d '[:space:]'
}

stuck_turns() {
  timeout 15 docker exec "$POSTGRES" psql -qtAX -U "$PG_USER" -d "$PG_DB" -c "
    select count(*) from app.turns
    where status in ('assembling', 'dispatched', 'running')
      and updated_at < now() - interval '30 minutes'
      and updated_at >= now() - interval '1 day'" 2>/dev/null | tr -d '[:space:]'
}

gateway_json=$(health "$GATEWAY" "$GATEWAY_PORT")
if [ -n "$gateway_json" ]; then
  gateway_healthy=1
  gateway_connected=$(field "$gateway_json" connected)
  own_sessions=$(field "$gateway_json" ownWhatsApp.sessions)
else
  gateway_healthy=0
  gateway_connected=0
  own_sessions=0
fi
if [ -n "$(health "$TOOLHOST" "$TOOLHOST_PORT")" ]; then toolhost_healthy=1; else toolhost_healthy=0; fi
gateway_mib=$(memory_mib "$GATEWAY")
box_failed=$(box_failures)
seeing_errors=$(people_seeing_errors)
stuck=$(stuck_turns)

metric() { # name value unit
  printf '{"MetricName":"%s","Value":%s,"Unit":"%s"}' "$1" "$2" "$3"
}
data="[$(metric GatewayHealthy "$gateway_healthy" Count)"
data+=",$(metric GatewayConnected "$gateway_connected" Count)"
data+=",$(metric OwnWaSessions "$own_sessions" Count)"
data+=",$(metric ToolhostHealthy "$toolhost_healthy" Count)"
# Left out when unknown, so a failed read is missing data, never a false zero.
[ -n "$gateway_mib" ] && data+=",$(metric GatewayMemoryMiB "$gateway_mib" Megabytes)"
[[ "$box_failed" =~ ^[0-9]+$ ]] && data+=",$(metric BoxStartFailures "$box_failed" Count)"
[[ "$seeing_errors" =~ ^[0-9]+$ ]] && data+=",$(metric PeopleSeeingErrors "$seeing_errors" Count)"
[[ "$stuck" =~ ^[0-9]+$ ]] && data+=",$(metric StuckTurns "$stuck" Count)"
data+="]"

if [ "${PROBE_DRY_RUN:-}" = 1 ]; then
  printf '%s\n' "$data"
  exit 0
fi
aws cloudwatch put-metric-data --region "$REGION" --namespace "Otie/$ENVIRONMENT" \
  --metric-data "$data"
