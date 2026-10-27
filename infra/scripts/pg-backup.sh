#!/usr/bin/env bash
# Nightly dump of the stack's Postgres to S3 (deploy/staging/README.md, "Backups"). Runs as root on
# the server from /etc/cron.d/otie-pg-backup; the instance role writes to the bucket. The dump is
# pg_dump's custom format (restore with pg_restore), streamed straight to S3: nothing lands on disk.
# The bucket is private, encrypted at rest (SSE-S3) and expires objects after 30 days.
#
#   OTIE_ENV=staging OTIE_BACKUP_BUCKET=<bucket> infra/scripts/pg-backup.sh
#
# Reports BackupFailed (1 or 0) to CloudWatch, like migrate.sh reports MigrationFailed.
set -uo pipefail

ENVIRONMENT=${OTIE_ENV:?set OTIE_ENV to staging or prod}
BUCKET=${OTIE_BACKUP_BUCKET:?set OTIE_BACKUP_BUCKET}
REGION=${AWS_REGION:-ap-southeast-1}
CONTAINER=${OTIE_PG_CONTAINER:-otie-postgres}
key="otie-$ENVIRONMENT/postgres/rift-$(date -u +%Y-%m-%dT%H%MZ).dump"

docker exec "$CONTAINER" pg_dump -U rift -d rift -Fc |
  aws s3 cp - "s3://$BUCKET/$key" --region "$REGION" --only-show-errors
status=$((PIPESTATUS[0] | PIPESTATUS[1]))
failed=$([ "$status" -eq 0 ] && echo 0 || echo 1)
echo "pg-backup: $key exit $status (BackupFailed=$failed, Otie/$ENVIRONMENT)" >&2

aws cloudwatch put-metric-data --region "$REGION" --namespace "Otie/$ENVIRONMENT" \
  --metric-name BackupFailed --value "$failed" --unit Count ||
  echo "pg-backup: could not report to CloudWatch" >&2
exit "$status"
