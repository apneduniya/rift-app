---
name: otie-watch
description: Check staging (later prod) for problems people hit without telling us — failed or stuck turns, repeated error replies, failing mail alerts, box starts, alarms, logs — and turn each new one into a triaged OT issue. Use for the daily watch run, after an alarm email, or when asked to check how staging is doing.
---

# Watch staging

Read-only. This skill finds and files problems; fixes go through `otie-fix` and Adarsh merges, as always. Never restart, redeploy, edit data or message a user from here.

## 0. Access

```bash
aws-otie sts get-caller-identity   # expired: stop and tell Adarsh to run `aws-otie sso login` (he approves it)
IID=$(aws-otie ec2 describe-instances --region ap-southeast-1 --filters Name=tag:Name,Values=rift-test-vm \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
```

Run the queries below on the server through SSM (`send-command` with `AWS-RunShellScript`, then `get-command-invocation`), as `docker exec otie-postgres psql -U rift -d rift -c "…"`. Select counts, codes, ids and times only: never message text, phone numbers or emails (ADR-0013).

## 1. What to look at (the last 24 hours)

Turns are filtered on `updated_at` (set when a turn ends), so a turn that started before yesterday's run and finished after it is still seen. Windows overlap a little; step 2 dedupes.

| Check                | Query or command                                                                                                                                                                                                                                                                                                                       | A problem when                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Alarms               | `aws-otie cloudwatch describe-alarms --region ap-southeast-1 --state-value ALARM`                                                                                                                                                                                                                                                      | any alarm in ALARM                                                                           |
| Failed turns by code | `select outcome->>'errorCode' code, count(*), count(distinct user_id) from app.turns where status in ('failed', 'no_reply') and updated_at > now() - interval '1 day' group by 1 order by 2 desc`                                                                                                                                      | any `box_*` code, any new code, or one code for one person over and over                     |
| Error replies        | `select user_id, count(*) from app.outbox_messages where (idempotency_key like '%:note' or idempotency_key like '%:no_reply') and created_at > now() - interval '1 day' group by 1 having count(*) >= 2`                                                                                                                               | anyone at all                                                                                |
| Stuck turns          | `select status, count(*), min(updated_at) from app.turns where status in ('assembling','dispatched','running') and updated_at < now() - interval '30 minutes' and updated_at >= now() - interval '25 hours' group by 1` (the probe's day plus slack, so a turn near the run time isn't missed; older rows are known, not new findings) | any                                                                                          |
| Failing mail alerts  | `select outcome->>'errorCode', outcome->>'account', count(*) from app.turns where outcome->'session'->>'scope' like 'mail-alerts\|%' and status = 'failed' and updated_at > now() - interval '1 day' group by 1, 2`                                                                                                                    | the same account failing again and again                                                     |
| Mail reads failing   | `select count(*) from dbos.operation_outputs where function_name = 'readAndAlert' and output like '%read\_failed%' and completed_at_epoch_ms > extract(epoch from now() - interval '1 day') * 1000` (a failed `/jobs` read writes no turn, so the row above can't see it)                                                              | more than a few, or more than the day before; find the account with `otie-debug`             |
| Box starts           | `select reason, count(*) filter (where started_at > now() - interval '1 day') last_day, count(*) filter (where started_at <= now() - interval '1 day') day_before from app.box_starts where started_at > now() - interval '2 days' group by 1` (every start, gateway or worker; the logs only show the worker's)                       | far above the day before, or near the Boat plan's limits (`docs/engineering/box-manager.md`) |
| Outbox               | `select status, count(*) from app.outbox_messages where created_at > now() - interval '1 day' and status not in ('sent') group by 1`                                                                                                                                                                                                   | `failed`, `blocked` growing, or `sending` older than 10 minutes                              |
| Logs arrive          | `aws-otie logs describe-log-streams --region ap-southeast-1 --log-group-name /otie/staging/worker --order-by LastEventTime --descending --max-items 1`                                                                                                                                                                                 | the last event is more than an hour old while the server is up                               |
| What's deployed      | `grep ^OTIE_TAG= /etc/otie/deployed.env` (the running images; the checkout can be newer after a rollback)                                                                                                                                                                                                                              | behind `origin/launch` with merged fixes waiting                                             |

For each problem, find the cause before filing: the turn's `outcome`, `docker logs -t --since … otie-worker` (or gateway, toolhost) around its time, and the code path. A number alone is not a finding.

## 2. Turn findings into work

1. **Already known?** `gh issue list -R apneduniya/rift-app --state open --search "<terms>"`. If so, add today's numbers as a comment and move on.
2. **New:** triage it (`otie-triage`), then open an issue with the Bug report template. Its number is its OT id. Fictional names only; say "one tester's family", never who.
3. **P0 or P1:** tell Adarsh at once (step 3), don't wait for the summary.
4. **Fix:** only when Adarsh says so, through `otie-fix`. A fix's lesson should make this check catch the problem sooner next time: a probe metric and alarm (`infra/probe/otie-probe.sh`, `infra/alarms.yaml`), or a new row in the table above.

## 3. Report

Send Adarsh one short WhatsApp message through `notify` on his VPS (`ssh contabo 'bash -lc "notify \"…\""'`), and print the same in the run:

```
Otie staging watch, <date>: <OK | n problems>
- OT-### P1 <one line> (new)
- OT-### <one line>: <today's number> (known)
Alarms: <none | names>. Deployed: <sha> (<n> merged fixes not deployed)
```

Counts and OT ids only. No names, numbers or message text, even to Adarsh.
