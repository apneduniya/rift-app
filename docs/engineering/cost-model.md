# v1 cost model (closed beta)

> Status: **Estimate** · updated 2026-10-18 (first version 2026-10-11) · Owner: Adarsh · USD. All prices below were read on **2026-10-18** from the vendor pages linked in each row. Usage figures are **assumptions**, stated below; replace them with measured numbers from `app.box_starts` once there is traffic. Re-run: `node scripts/cost-model.mjs` (options in the script header).

## Whole stack, v1 (2026-10-18)

**Budget (Adarsh, 2026-10-18): about $60–70 a month in total (soft) for 50–100 users.** That covers everything, not just Boat: boxes, browser VMs, app hosting, the gateway, worker and toolhost, Postgres, storage and egress, transcription, Composio, WhatsApp, domains, and monitoring and logging.

**AI model usage is not in this budget, by design.** Each person's own Claude or ChatGPT plan runs their agent (ADR-0005, ADR-0016). Checked against the docs and the code on 2026-10-18:

- ADR-0005 §0: "Zero Rift tokens for chat". The setup chat is a fixed script, and there is no Rift-keyed fallback (§3a, budget $0).
- Background work (routines, the profile scan ADR-0023, school mail ADR-0024) runs in the family's box on their plan.
- No code calls Anthropic, OpenAI or OpenRouter with a Rift key. The only matches for `ANTHROPIC_API_KEY` are the driver tests that make sure it is stripped.

There are three exceptions, counted below:

1. **Speech-to-text.** ADR-0005 §0 lists it as Rift-paid. As built (ADR-0014), whisper.cpp runs inside the box, so it costs box compute (`standard` starts), not a vendor. That cost is in the box line.
2. **Embeddings.** ADR-0005 §0 lists them as Rift-paid. `memory_facts.embedding` (1024 dimensions) exists, but nothing computes it yet. At $0.02 per million tokens (OpenAI `text-embedding-3-small`, or Voyage `voyage-4-lite`), 100 users cost under $0.05 a month. Counted as $0.05.
3. **The `fast` role.** ADR-0005 §2 and ADR-0008 ("≈ $0.24 per user per month, Rift-keyed `fast` model") still describe a Rift-keyed small model for routing, memory extraction and auto-review. It is **not built**, and it contradicts ADR-0005 §0. If it were built at that rate, it would add ≈ $12–24 at 50–100 users. Counted as $0, and **flagged for a decision**: drop the role, or move it into the box.

### Assumptions

| Assumption | Value | Why |
|---|---|---|
| Users per household (one box per household, ADR-0016 §1a) | 2–2.5. **50 users ≈ 20–25 households; 100 users ≈ 40–50.** Both ends are modelled | Families of a parent pair plus a teen. Fewer households means fewer boxes |
| Conversations per user per day | 2.5 (a short exchange of about 3 messages, so ~7.5 messages a day) | MVP scope: Family Week, the School page, trips, reminders |
| Routine runs in the box per household per day | 1.5 (the daily summary, on by default for the admin and co-admin) | ADR-0006 as built |
| Box busy time per conversation | 1.5 min (≈ 3 CLI turns plus one voice note) | Turns 4–7 s each (ADR-0016 §2a); a 60 s note takes 7–11 s on `standard` |
| Voice notes | ~1 per user per day. 30% of cold starts run at `standard` (4 vCPU / 8 GB), the rest at `small` | Dynamic sizing (ADR-0016) |
| When conversations happen (household's local time) | 70% in ~5 active hours, 25% across the other 10 daytime hours, 5% in 9 night hours | Morning and evening family peaks |
| School-portal reads (ADR-0025): one throwaway `small` VM per read | 2 reads per household per day, 3 min each including boot. **Each read is also a Boat start** | ADR-0025 §5: 2 children × 1 read a day |
| Box model | Conversations arrive at random in each band. A box stays awake for its warm window plus ~30 s of sweep lag. A conversation inside the window is warm; otherwise it is a cold start | `scripts/cost-model.mjs` |

### Monthly lines

| Line | $/month | Source (read 2026-10-18) |
|---|---|---|
| EC2 t4g.medium, ap-southeast-1, on-demand (web, worker, gateway, toolhost, vault, Postgres; ADR-0012) | 30.95 | $0.0424/h, [ec2.shop](https://ec2.shop/?region=ap-southeast-1) and the AWS price list |
| EBS gp3, 40 GB (root + Postgres) | 3.84 | $0.096/GB-month, [AWS EBS pricing](https://aws.amazon.com/ebs/pricing/) |
| EBS snapshots, ~20 GB incremental (7 daily) | 1.00 | $0.05/GB-month, same |
| S3: WAL archive and base backups, ~10 GB plus requests | 0.50 | $0.025/GB-month; PUT $0.005 per 1k, [S3 pricing](https://aws.amazon.com/s3/pricing/) |
| Public IPv4 (the server's egress; Cloudflare Tunnel needs no inbound) | 3.65 | $0.005/h, [VPC pricing](https://aws.amazon.com/vpc/pricing/) |
| KMS: app, vault and box-secret keys (requests stay in the free 20k with the caching key provider) | 3.00 | $1 per key per month, [KMS pricing](https://aws.amazon.com/kms/pricing/) |
| SSM Parameter Store (standard), CloudWatch (free tier: 10 metrics, 10 alarms, 5 GB logs; the alerting stack uses 10 metrics and 12 alarm metrics, so ≈ $0.20, [Alerting](#alerting)), egress (first 100 GB free) | 0 | [Systems Manager](https://aws.amazon.com/systems-manager/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/), [EC2 data transfer](https://aws.amazon.com/ec2/pricing/on-demand/) |
| Cloudflare Free (DNS, proxy, TLS, WAF managed ruleset); Tunnel | 0 | [cloudflare.com/plans](https://www.cloudflare.com/plans/). Tunnel price **not verified** on a price page; Zero Trust Free covers 50 users |
| App hosting for app.heyotie.com | 0 extra | On the same server (ADR-0012 v1). Alternatives: Vercel Pro $20 per seat (Hobby is non-commercial only), Fly `shared-cpu-1x` ≈ $3.69 (iad), Cloudflare Workers Paid $5 |
| Domain heyotie.com (.com renewal $18.48 a year) | 1.54 | [Namecheap](https://www.namecheap.com/domains/registration/gtld/com/) |
| WhatsApp: one prepaid SIM kept active (SIMBA SGD 10 per 30 days at 0.7817 USD/SGD). Baileys has no per-message fee | 7.93 | [simba.sg](https://simba.sg/personal-prepaid). Register it on an NRIC or FIN, not a passport |
| Monitoring and alerting: Sentry Developer (free: 5k errors, 1 cron monitor, 1 uptime monitor) plus Better Stack free (10 monitors **and heartbeats**, email and Slack alerts) | 0 | [sentry.io/pricing](https://sentry.io/pricing/), [betterstack.com/pricing](https://betterstack.com/pricing). Both free tiers are labelled "personal/hobby". Next step up: UptimeRobot Solo $12–13 or Sentry Team $26–29. See [Alerting](#alerting) |
| Email: Resend (setup reminders) | 0 | Free tier, **not verified** today |
| Transcription | 0 | whisper.cpp in the box (ADR-0014); in the box line |
| Embeddings (exception 2) | 0.05 | Above |
| **Fixed lines, total** | **52.45** | |
| **Boat** (household boxes and school-portal browser VMs): the $20 plan, which comes back in full as sandbox time | **max(20, compute)** | [pricing](https://docs.boat.dev/pricing.md): `small` $0.018/h, `default` $0.036/h, **billed per second** ([billing increment](#boats-billing-increment)), $0 while stopped, egress free, 10 named snapshots free. Seats: "an organization pays the plan price once per seat", and each seat adds the plan's time, sandboxes and starts. [limits](https://docs.boat.dev/limits.md): $20 plan 200 starts a day (12/min, 60/h), 100 at once; $100 plan 840 a day |

**Counted exceptions (not in the totals below; add them if chosen):**

| Exception | $/month | Note |
|---|---|---|
| **Composio Pro** (+ Zero Data Retention at $0.0001 per call) | +29 (+~1) | ADR-0019 says "Pro + ZDR before the first real user". Hobby ($0, 100k calls) covers 50–100 users by volume, but Composio's page doesn't say whether Hobby may serve production users. **This one line puts the total over budget. Needs a decision** |
| Staging (t4g.small office hours + 20 GB gp3; ADR-0012) | +6.5 | Or none until there is a second developer |
| The `fast` role, if built with a Rift key (exception 3) | +12–24 | Not built |

### Totals

These are the fixed lines plus Boat (household boxes and school-portal reads), with the adaptive warm window defaults (10 / 2 / 1 min, below). `node scripts/cost-model.mjs` produces this table.

| Users | Households | Box hours/mo | Browser-read hours/mo | Boat compute | Boat bill | Starts/day (limit 200) | **Total** | Same with the old fixed 10-min window |
|---|---|---|---|---|---|---|---|---|
| 50 | 20 | 698 | 61 ($1.09) | $17.43 | $20.00 | 177 (>80%) | **$72.45** | $74.31 (176 starts/day) |
| 50 | 25 | 740 | 76 ($1.37) | $18.69 | $20.00 | 196 (>80%) | **$72.45** | $75.80 (195 starts/day) |
| 100 | 40 | 1,397 | 122 ($2.19) | $34.87 | $34.87 | 354 ⚠ over | $87.32 before the cap; **not workable on one $20 seat** (starts) | $96.17 (352 starts/day) |
| 100 | 50 | 1,481 | 152 ($2.74) | $37.39 | $37.39 | 393 ⚠ over | $89.84 before the cap; same | $99.14 (391 starts/day) |

**Budget left for box compute after the fixed lines:** $70 − $52.45 = **$17.55**. That is less than Boat's $20 floor. So any month on one $20 seat costs **$72.45**. Box compute and browser reads are free up to $20 (it comes back as sandbox time) and cost extra above that. The fleet cost cap (`BOX_MONTHLY_BUDGET_USD`, default 20) aims at that $20 of credit, less what browser reads use.

**Verdict: the $60–70 target is not met at list price.**
- **50 users:** ≈ $72.45. The fixed lines alone ($52.45) plus Boat's $20 floor already pass $70, before any box compute.
- **100 users:** ≈ $92.45. One $20 seat runs out of starts, so the cheapest workable setup is two seats.

No warm-window setting changes either figure. The levers are listed below:
- AWS Activate credits or a savings plan;
- a second Boat seat only when needed;
- batching portal reads;
- the Composio Pro decision;
- the unbuilt `fast` role.

**What this says:**

1. **At 50 users the stack lands at ≈ $72.45 at list price, about $2.50 over the soft ceiling.** All of the overshoot is fixed lines: Boat compute ($17.40–18.70, browser reads included) fits inside the plan's returned credit. Ways to get under $70:
   - The team's AWS Activate credits (DEC-6) make the $43 of AWS lines $0 in cash while they last.
   - A 1-year Compute Savings Plan or reserved t4g.medium (≈ 30–40% off EC2, **not verified** today).
   - IPv6-only egress, to drop the public IPv4. Untested with WhatsApp, Boat and Composio.
2. **Starts, not dollars, are the limit, and school-portal reads use them too.**
   - **At 50 users** the fleet needs 177–196 starts a day, against 200: 137–146 box wakes plus 40–50 reads.
   - **Batch each family's reads into one VM per sweep** (both children, one start) instead of one VM per child. That brings it to 157–171. Recommended before launch.
   - **At 100 users** it needs 354–393 a day on one $20 seat. No warm window fixes that: 30-minute windows still need ~250 box wakes alone.
   - The cheapest fix is a **second Boat seat**: an organization pays the plan price per seat, and each seat adds 200 starts and $20 of returned time. That makes 400 starts and ≈ **$92.45** in total. The $100 plan (840 starts) would bring the total to ≈ $152.
   - The cost cap holds compute near the credit (compute is $11–12 at the 1-minute floor), but once the starts run out Boat answers 429 and messages wait.
   - **Needs a decision before about 60 users.** Measure starts per household in the first weeks: at 1.5 conversations per user a day and batched reads, 40 households fit in about 230 starts.
3. **Composio Pro (+$29) is the largest discretionary line.** With it, the 50-user total is ≈ $101.
4. **The start-limit rule counts browser VMs too** (since 2026-10-18, ADR-0025). Browser VMs come from a second provider instance, so they aren't in `app.box_starts`. Each one is recorded in `app.browser_vm_starts`, and `box_fleet_usage` adds them to the starts and to `small` compute. A family's queued reads share one VM (up to 5), so a family's reads due together cost one start.
   - With the defaults, at 50 users, household boxes make 137–146 starts a day. That is under the rule's 80% threshold (160), so the rule stays off and the table above is what the defaults do.
   - Don't lower `BOAT_STARTS_PER_DAY` to make room for reads. Below the household's own start rate the rule would hold every window, night included, at 10 minutes. That is the fixed-10 column ($74–76, over the $20 credit) and saves only about 1% of starts, because longer windows barely change starts at this usage.
   - Browser starts are counted (above); still alert on Boat `429` (below).

### Your own WhatsApp (ADR-0030, 2026-10-21)

Each WhatsApp a parent links is one always-on, read-only socket on the gateway, and the groups they pick are stored in Postgres. `node scripts/cost-model.mjs` prints this table (the `ownWa` block in the script):

| Users | Sessions | Gateway memory floor / plan / worst | Messages stored a day | Rows kept (60 days) | Table size | Fits the server | KMS $/month (one data key per session) | Box starts |
|---|---|---|---|---|---|---|---|---|
| 50 | 20 | 16 / 100 / 300 MB | 2,400 | 144,000 | 55 MB | yes | $0.00 (≈ $0.002) | 0 |
| 100 | 40 | 32 / 200 / 600 MB | 4,800 | 288,000 | 110 MB | yes | $0.00 (≈ $0.004) | 0 |

- **KMS stays flat** (2026-10-22): each session has one data key for its whole life (ADR-0030 §3): one `GenerateDataKey` when it pairs, one `Decrypt` each time a gateway starts it (a restart a day assumed: about 32 requests a session a month). Signal key writes, about 1,000 a day for a busy parent, are sealed locally with that key. Before this, each write was a `GenerateDataKey`: $1.82 a month at 50 users, $3.65 at 100.

- **Measured:** 0.5–0.8 MB RSS per idle Baileys socket (`pnpm --filter @rift/channels measure-memory -- 200`; a silent local server, no WhatsApp). **Estimated:** 5 MB per live paired session, 15 MB worst case, for Signal sessions, group sender keys and caches. Replace with the gateway's RSS once sessions run.
- **Assumed:** 80% of users are parents, half link, 4 groups each, 30 messages a group a day, 400 bytes a row; the rest of the stack uses ~2.6 GB of the t4g.medium's 4 GB.
- **No box starts.** Messages are stored, never turned into turns; the model reads them inside a conversation the parent started.
- **Breaks the budget only if** live sessions measure above ~37 MB each at 40 sessions: then the server needs a t4g.large (+$31). Try `--set ownWa.memMb.worst=40`.

**Several phones per parent** (Adarsh, 2026-10-22: any phone, no limit; ADR-0030 §1, §10). Each linked phone is one more always-on socket (5–15 MB). The script prints a second table for parents who link 2 or 3 phones each (their own, a child's, a work phone), same assumptions otherwise (`--set ownWa.multiPhone=2,3`):

| Users, phones per linking parent | Sessions | Gateway memory floor / plan / worst | Messages stored a day | Rows kept | Table size | Fits the server | Extra $/month |
|---|---|---|---|---|---|---|---|
| 50, 2 | 40 | 32 / 200 / 600 MB | 4,800 | 288,000 | 110 MB | yes | $0.00 |
| 100, 2 | 80 | 64 / 400 / 1,200 MB | 9,600 | 576,000 | 220 MB | yes | $0.01 (KMS) |
| 50, 3 | 60 | 48 / 300 / 900 MB | 7,200 | 432,000 | 165 MB | yes | $0.01 (KMS) |
| 100, 3 | 120 | 96 / 600 / 1,800 MB | 14,400 | 864,000 | 330 MB | **no** | **$30.96** (t4g.large) |

- At 100 users with 3 phones per linking parent, the worst case (15 MB a session) no longer fits next to the stack: the t4g.large is +$31 a month, which **breaks the ~$60–70 budget**. At the planning figure (5 MB) it still fits; the break-even is ~12.5 MB a session at 120 sessions (~18.7 MB at 80).
- **The watch is `/health`** on the gateway: `ownWhatsApp: {sessions, linked}` (numbers only) beside the process RSS. Alert when RSS minus the baseline, divided by `sessions`, passes ~12 MB, or when `sessions` passes 80 on the shared t4g.medium. There is no per-parent limit to fall back on (accepted risk, ADR-0030 §10).

### Boat's billing increment

**Per second, with no minimum per start.** Checked three ways on 2026-10-18:

- [pricing.md](https://docs.boat.dev/pricing.md): "You pay per second, only while a sandbox runs. A stopped sandbox costs no machine time." The page header says "billed per second". The page lists no minimum per start. "There is no fee per start", but starts count against the start limits.
- The spike's usage readings (box-manager.md, 2026-10-18) were not multiples of a minute: "34 billable seconds" for the e2e box, and 257 s and 2,549 s for others.
- Weaker evidence: the account's own counter. `GET /limits` reported `creditUsedSeconds` = 14,782 `default`-equivalent seconds for the day, across about 46 starts by two sessions. Per started hour that would have been at least 46 × 1,800 = 82,800. But the counter did not move after a known 27-second test box, so it may be cached or lagging. Treat it as consistent with the evidence above, not as proof.
- **Not done:** a clean before-and-after reading of one sandbox's bill (`GET /sandboxes/{id}/usage`, read before deleting it). The trial's 25 starts an hour were used up when this was written.

Measured on Boat (ADR-0025 §5, 2026-10-18): a read keeps its VM 12–23 s and the VM answers 8–12 s after the create call, so a read costs ≈ $0.0001. The older estimate, kept for comparison: a 3-minute portal read costs ≈ $0.0009, and ADR-0025's volume (≈ 3,600 reads a month at 100 users) costs ≈ $3, as ADR-0025 §5 estimated. No redesign is needed for billing. Batching reads is still worth doing, for the start limit. If Boat ever billed per started hour, the same reads would cost ≈ $65 a month (`--set boat.minBilledMinPerStart=60`). The cheapest design that still works would then be one VM per family per sweep. Running the browser inside the household box under a separate Unix user would break ADR-0018/0025 ("never in the agent box").

**Box-hours spent on this estimate's live measurements (2026-10-18):** about 0.5 `small`-hours and ~21 starts (≈ $0.01). Every test sandbox was deleted.

### Alerting

**Built (2026-10-22): CloudWatch alarms to SNS email** ([infra/alarms.yaml](../../infra/alarms.yaml), [ops-runbook.md](ops-runbook.md#alerting)). It covers own-WhatsApp 403, the Otie number's 403, halt and disconnect, gateway and toolhost health, box start failures, migration failure, a failed or missing nightly backup, and gateway memory. 11 custom metrics (7 from a minute probe on the server, 1 from the backup job, 3 from log filters) and 12 alarms (13 alarm metrics). The free tier (10 metrics, 10 alarm metrics, 5 GB logs per account) leaves **≈ $0.90 a month** per environment; ≈ $4.60 without it. The CloudWatch agent's CPU, memory and disk metrics (ADR-0012) are custom metrics too, so with it add ≈ $1–1.50. SNS email is free up to 1,000 a month. No new vendor.

**Still recommended for the rest (not built): $0.**
- **Sentry Developer** for errors, with one cron monitor.
- **Better Stack free** for uptime and heartbeats: 10 monitors and heartbeats, email and Slack.
- **AWS Budgets** alarms at $40 and $60 (ADR-0012).

Each check below is either a Sentry error event or a **heartbeat** URL the worker pings only while the check passes. A missed ping alerts. So no new paid service is needed. If the free tiers' "personal/hobby" terms rule them out, UptimeRobot Solo ($12–13) is the cheapest paid fallback, and it does not fit the budget at 50 users.

| Alert on | Signal (all exist today, or are one query away) |
|---|---|
| A closed family's box delete keeps failing | `boxes.destroy_attempts > 24` (about a day of hourly retries), or `box_destroy_failed` log lines |
| Worker workflow or step failures | DBOS workflows in `ERROR`; errors reported to Sentry from the turn, routine and sweep workflows |
| Outbox messages stuck | `outbox_messages` queued more than 10 minutes, or failed with `daily_cap` or `not_connected` |
| WhatsApp disconnected | Gateway `/health` (`lastInboundAt`, connected); ADR-0012 says alert after 2 minutes |
| Box cost and starts | Month-to-date box spend (`box_fleet_usage`) past 80% of `BOX_MONTHLY_BUDGET_USD`; starts in 24 h past 80% of the plan; any Boat `429` or `402` (`capacity`) |
| Boxes | `box_stop` with reason `over_budget`; boxes in `error` state; a `box wake` failure rate above a few per hour |
| Backups | WAL archive older than 15 minutes; a restore drill overdue (ADR-0012) |
| School-portal reads | Reads ending `redaction_blocked` (any), `layout_changed`, or browser tasks left by a lost lease (`browser_tasks_lost`) |
| Server | Disk at 70% and 85%; container OOM restarts; the EC2 status check (CloudWatch free alarms) |

### Warm window defaults and their cost

The adaptive warm window (ADR-0016 §8, `packages/box-manager/src/warm.ts`) sets how long a box stays awake after its last use. Over the month, a longer window costs awake hours and saves cold starts.

| Setting (env) | Default | Monthly effect at 50 users (20–25 households) |
|---|---|---|
| Active hours, or a conversation going on (`BOX_WARM_ACTIVE_MIN`) | 10 min | The biggest lever: at 15 min, compute rises to $22–23.5 (over the $20 credit); at 6 min it falls to $12–13 |
| Other daytime hours (`BOX_WARM_QUIET_MIN`) | 2 min | ±$0.5 per minute |
| Night, 22:00–07:00 local (`BOX_WARM_NIGHT_MIN`, `BOX_WARM_NIGHT_HOURS`) | 1 min | Small. Not 0: a reply a minute later would otherwise pay a full resume and a start |
| Fleet cost cap (`BOX_MONTHLY_BUDGET_USD`) | $20 | Spending ahead of the calendar: at most the quiet window. Over budget: everyone gets the night window |
| Start pressure (`BOAT_STARTS_PER_DAY`) | 200 | Past 80% of the daily starts, at least the active window (unless over budget) |

### Re-running

```bash
node scripts/cost-model.mjs                                   # the tables above
node scripts/cost-model.mjs --set convPerUserDay=1.5          # change usage
node scripts/cost-model.mjs --set warm.activeMin=15           # try another window
node scripts/cost-model.mjs --set composio=29 --set staging=6.5
node scripts/cost-model.mjs --set boat.planUsd=40 --set boat.startsPerDay=400   # two $20 seats
node scripts/cost-model.mjs --set readsPerHouseholdDay=1                        # batched portal reads
node scripts/cost-model.mjs --set boat.minBilledMinPerStart=60                  # if billing were per started hour
```

Measured inputs to replace the assumptions with, once there is traffic:
- `select date_trunc('day', started_at), count(*) from app.box_starts group by 1` gives starts a day.
- `sum(stopped_at - started_at)` by `size_class` gives awake hours.
- The `box_stop` log lines carry the warm window's reason.

**Worst-case protections (applied):**

| Protection | Where |
|---|---|
| Fleet cost cap on awake time (`BOX_MONTHLY_BUDGET_USD`) and start-limit awareness | ADR-0016 §8 (adaptive warm window) |
| Box concurrency cap; extra turns queue. Plan upgrades only by a person | ADR-0016 §6a, ADR-0006 |
| No Rift-keyed fallback model ($0 budget) | ADR-0005 §3a |
| Voice transcription capped at 20 minutes per user per day | ADR-0014 |
| AWS Budgets alarms at $40 and $60; Boat start-rate stagger | ADR-0012, ADR-0016 §6a |
| Composio stays on Hobby until a decision on Pro + ZDR | ADR-0019 |

---


**School portal reads (ADR-0025):** one Boat `small` VM per read at $0.018/h, about 2–3 minutes each, so about $0.001 per read. Assuming 60 families × 2 children × 1 read a day, that is about $4 a month. This assumes per-minute billing, which Boat's pricing page doesn't state; per-started-hour billing would make it about $65 a month. Confirm before launch.

## Target layout (later): self-hosted fleet on ECS

> Priced 2026-10-11 and not refreshed. Its Anthropic, OpenRouter and fallback rows predate ADR-0005 §0 ("zero Rift tokens", no fallback), so those rows are $0 today.

The sections below price the full ADR-0012 / ADR-0016 §7 layout, for when load, uptime or data-region needs justify it.

## Bottom line

| | 30 beta users | 100 beta users |
|---|---|---|
| AWS production | **≈ $490 / month** | **≈ $770 / month** |
| AWS staging (scheduled, see levers) | ≈ $130 / month | ≈ $150 / month |
| Non-AWS services | ≈ $60–120 / month | ≈ $170–350 / month |
| **Total** | **≈ $680–740 / month** | **≈ $1,090–1,270 / month** |
| Per active user | ≈ $23–25 | ≈ $11–13 (marginal user ≈ $3–4) |

Users' own Claude / ChatGPT plans pay for the main agent (ADR-0005), so model cost is not in these numbers except Rift's small onboarding and internal models.

**AWS credits:** the team's AWS organisation has Activate credits (Notion DEC-6). At these rates they cover AWS for roughly a year of beta; cash spend is then mostly the non-AWS lines.

## Production breakdown

| Component | Beta profile | 30 users | 100 users | Source |
|---|---|---|---|---|
| **Box host** (Firecracker, nested virtualisation) | 1 × m7i.xlarge (4 vCPU, 16 GB) ≈ 8 concurrent boxes at 1 vCPU / 1.5 GB; 100 users → m7i.2xlarge (≈ 16–18 concurrent) | $184 | $368 | Verified: $0.252 / $0.504 per hour |
| Box host disk (gp3, NVMe cache + images) | 100–200 GB | ≈ $10 | ≈ $20 | ≈ |
| **Control plane on Fargate (ARM/Graviton)** | web 0.5 vCPU/1 GB; worker 2 × 0.5/1; gateway 0.25/0.5; toolhost 0.5/1; vault 0.25/0.5 (100 users: web ×2, worker 2 × 1/2, toolhost ×2) | $90 | $162 | Verified: $0.04045 / vCPU-h, $0.00442 / GB-h |
| **Postgres** (RDS, db.t4g.medium, Single-AZ + PITR) | 20–40 GB gp3 | $77 | $80 | Verified: $0.102 / h; storage $0.138 / GB-mo |
| NAT gateway (1) | egress to Google, Anthropic, WhatsApp | ≈ $45 | ≈ $50 | ≈ |
| Load balancer (public, for web + webhooks) | 1 ALB | ≈ $25 | ≈ $25 | ≈ |
| AWS WAF | 1 web ACL, managed rules | ≈ $12 | ≈ $15 | ≈ |
| Public IPv4 (ALB) | 2 | ≈ $7 | ≈ $7 | ≈ |
| KMS (app, vault, workspace keys) + Secrets Manager | data-key caching | ≈ $10 | ≈ $10 | ≈ |
| S3 (media, workspaces, exports), ECR, Route 53 | | ≈ $5 | ≈ $8 | ≈ |
| CloudWatch logs + metrics (no content, 14-day retention) | | ≈ $15 | ≈ $25 | ≈ |
| **Total** | | **≈ $490** | **≈ $770** | |

Multi-AZ RDS (recommended from wave 2): +$75. A second box host in another AZ: +$184.

## Non-AWS

| Item | 30 users | 100 users | Notes |
|---|---|---|---|
| Composio | $0 (Hobby) | ≈ $41 (Pro $29 + Zero Data Retention) | ADR-0019; Pro + ZDR from the first real user |
| Anthropic API (Rift-keyed `fast` role: routing, memory extraction, auto-review, notification gate) | ≈ $15–40 | ≈ $50–120 | Assumes ~30 small calls/user/day on Haiku 5.5 ($0.10 / $0.50 per MTok) with caching; first-run read ≈ $0.03–0.50 per user once |
| OpenRouter (onboarding model before a plan is connected) | ≈ $5 | ≈ $10 | |
| Fallback when a user's plan is out (Q16) | cap $25 | cap $75 | Hard monthly cap |
| Speech-to-text | ≈ $15–30 | ≈ $45–90 | ~5 min of voice notes per user/day; vendor TBD (Q9) |
| WhatsApp number (one, already bought; keep its plan active) | ≈ $10–15 | ≈ $10–15 | + one Android phone once; standby later |
| Sentry / observability | $0–26 | $26 | Free tiers first |
| Domain, email | ≈ $3 | ≈ $3 | |

## One-off costs

| Item | Cost | When |
|---|---|---|
| Google CASA security assessment (for Gmail scopes) | ≈ $540–4,500 per year (assessor quotes) | Before Gmail beyond 100 accounts |
| Vault and box pen test | ≈ $2,000–8,000 (estimate; scope-dependent) | Before wave 1 (ADR-0017 gate) |
| Phones for Rift numbers | ≈ $150–300 each | M1 |
| Legal review (WhatsApp ToS, DPDP children's data, privacy policy) | Quote needed | Before wave 1 |

## Levers that save money without weakening security or tenant isolation

| Lever | Saves | Trade-off |
|---|---|---|
| **Use the Activate credits** | AWS cash ≈ $0 for ~a year | — |
| **Single-AZ RDS with point-in-time recovery** until wave 2 | $75 / mo | An AZ outage means minutes to an hour of downtime; no data loss beyond ~5 min |
| **One box host**, auto-replaced by its Auto Scaling group; small warm pool (2 VMs) | $184 / mo vs two hosts | Host loss = a few minutes where users get Rift's fallback model; boxes are disposable, workspaces in S3 |
| **Graviton (ARM) Fargate** for the control plane | ≈ 20% of Fargate | None (Node runs on ARM; only box hosts need Intel) |
| **Service discovery instead of an internal ALB** for the toolhost | ≈ $20 / mo | None |
| **S3 gateway endpoint (free); skip KMS/Secrets interface endpoints** in beta | ≈ $20–40 / mo | Those calls go via NAT over TLS |
| **Staging runs office hours only** (Fargate scaled to 0, box host stopped, small RDS, a NAT instance instead of a NAT gateway) | ≈ $300 / mo vs always-on | Staging unavailable at night |
| **Compute Savings Plan** after ~3 months of stable usage | ≈ 30% on box host + Fargate | 1-year commitment |
| Logs: metadata only, 14-day retention | ≈ $20–50 / mo | Matches the no-content telemetry rule |

**Not to cut:** KMS envelope encryption, RLS, the separate vault service and key, private subnets, WAF, per-user Firecracker isolation, backups. Together they cost under $50 a month.

## What drives cost as we grow

1. **Concurrent active boxes** (not total users): each extra ~8 concurrent users ≈ one more m7i.xlarge ($184). Idle users cost ~0 (boxes released after 10 minutes).
2. **Rift-keyed model calls** (fast role, fallback); budgeted per user (ADR-0005).
3. **Voice minutes** (STT).
4. Composio tool calls beyond 100k per month (≈ $0.0003 each).

For reference, a managed box substrate (Maritime: flat ~$1 per machine per month, Starter $20 for 20 machines) would undercut the self-hosted box host at beta scale; the self-hosted choice (ADR-0016) buys data region and control.
