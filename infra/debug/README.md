# Read-only debugging of one account (staging)

Set up 2026-11-10 (Adarsh) so an operator, or the ops agent on the team's server, can look into a
problem reported for any account without an admin sign-in, and without seeing anyone's messages
(ADR-0013: logs and metrics carry metadata only).

## What it is

- **IAM user `otie-debug-readonly`** with the inline policy in
  [`otie-debug-readonly-policy.json`](otie-debug-readonly-policy.json). It can:
  - read the `/otie/*` CloudWatch log groups, metrics and alarms;
  - run **one** SSM document, `OtieDebugQuery`, and only on the instance tagged
    `Name=rift-test-vm`. `AWS-RunShellScript` and every other document are refused, and so are
    Parameter Store reads.
- **SSM document `OtieDebugQuery`**, built by [`build-document.sh`](build-document.sh) from
  [`otie-debug-query.sql`](otie-debug-query.sql). It runs the fixed queries in a read-only
  transaction (`psql` inside `otie-postgres`) for one account and returns status fields, ids and
  timestamps only:
  - `account`: user id, the hashed id the logs carry (`logUserId`), status, onboarding step,
    family, role, sign-in methods, and whether WhatsApp is linked (last 4 digits only);
  - `box`, `plans` (own and shared with the family), `apps`;
  - `turns` (last 25, with error codes), `outbox` (last 20, status and error), `browser` (state).

  `Who` must match a user id, a phone number or an email (`allowedPattern`), so nothing else
  reaches the shell or the SQL. The value is passed to `psql` as a variable (`:'who'`), never
  spliced into a query.

## Use

The key is the team's to hold; the ops server keeps it as `OTIE_DEBUG_AWS_ACCESS_KEY_ID` and
`OTIE_DEBUG_AWS_SECRET_ACCESS_KEY` in its secrets file, and its `otie-debug` command wraps:

```bash
aws ssm send-command --document-name OtieDebugQuery --instance-ids <rift-test-vm> \
  --parameters 'Who=+6591234567,Check=turns'
aws ssm get-command-invocation --command-id <id> --instance-id <rift-test-vm>
aws logs filter-log-events --log-group-name /otie/staging/worker --filter-pattern '"<box id or log user>"'
```

Log lines carry box ids and, for app events, the hashed user id (`user`), which the `account`
section prints as `log_user`.

## Change it

1. Edit `otie-debug-query.sql` (keep it read-only and metadata only), then test it once as an admin
   through SSM.
2. `bash infra/debug/build-document.sh > /tmp/doc.json`, then
   `aws ssm update-document --name OtieDebugQuery --content file:///tmp/doc.json --document-format JSON --document-version '$LATEST'`
   and `aws ssm update-document-default-version --name OtieDebugQuery --document-version <new>`.
3. A policy change: `aws iam put-user-policy --user-name otie-debug-readonly --policy-name otie-debug-readonly --policy-document file://infra/debug/otie-debug-readonly-policy.json`.

To revoke access: `aws iam delete-access-key --user-name otie-debug-readonly --access-key-id <id>`.
