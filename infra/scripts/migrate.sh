#!/usr/bin/env bash
# Run database migrations and report the result to CloudWatch (ADR-0012; ops-runbook.md, "Deploy"
# and "Migration failed"). The runbook runs migrations only through this wrapper, so a failure
# always reaches the otie-<env>-migration-failed alarm: MigrationFailed is 1 on a non-zero exit,
# 0 on success. The migration command's own output and exit code pass through unchanged.
#
#   OTIE_ENV=prod infra/scripts/migrate.sh                        # pnpm --filter @rift/db db:migrate
#   OTIE_ENV=prod infra/scripts/migrate.sh docker compose run --rm migrate   # any other command
#   OTIE_ENV=staging MIGRATE_REPORT=0 infra/scripts/migrate.sh    # don't report (local runs)
#
# Needs MIGRATION_DATABASE_URL for the default command (the migration role, never rift_app) and,
# to report, the aws CLI with cloudwatch:PutMetricData.
set -uo pipefail

ENVIRONMENT=${OTIE_ENV:?set OTIE_ENV to staging or prod}
REGION=${AWS_REGION:-ap-southeast-1}
if [ $# -eq 0 ]; then set -- pnpm --filter @rift/db db:migrate; fi

"$@"
status=$?
failed=$([ "$status" -eq 0 ] && echo 0 || echo 1)
echo "migrate: exit $status (MigrationFailed=$failed, Otie/$ENVIRONMENT)" >&2

if [ "${MIGRATE_REPORT:-1}" = 1 ]; then
  aws cloudwatch put-metric-data --region "$REGION" --namespace "Otie/$ENVIRONMENT" \
    --metric-name MigrationFailed --value "$failed" --unit Count ||
    echo "migrate: could not report to CloudWatch; check the run by hand" >&2
fi
exit "$status"
