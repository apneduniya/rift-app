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
| Browser VMs (ADR-0018) | 0.05 tasks per user per day, 4 min each at `standard` | A weekly school-portal check per family |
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
| SSM Parameter Store (standard), CloudWatch (free tier: 10 metrics, 10 alarms, 5 GB logs), egress (first 100 GB free) | 0 | [Systems Manager](https://aws.amazon.com/systems-manager/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/), [EC2 data transfer](https://aws.amazon.com/ec2/pricing/on-demand/) |
| Cloudflare Free (DNS, proxy, TLS, WAF managed ruleset); Tunnel | 0 | [cloudflare.com/plans](https://www.cloudflare.com/plans/). Tunnel price **not verified** on a price page; Zero Trust Free covers 50 users |
| App hosting for app.heyotie.com | 0 extra | On the same server (ADR-0012 v1). Alternatives: Vercel Pro $20 per seat (Hobby is non-commercial only), Fly `shared-cpu-1x` ≈ $3.69 (iad), Cloudflare Workers Paid $5 |
| Domain heyotie.com (.com renewal $18.48 a year) | 1.54 | [Namecheap](https://www.namecheap.com/domains/registration/gtld/com/) |
| WhatsApp: one prepaid SIM kept active (SIMBA SGD 10 per 30 days at 0.7817 USD/SGD). Baileys has no per-message fee | 7.93 | [simba.sg](https://simba.sg/personal-prepaid). Register it on an NRIC or FIN, not a passport |
| Monitoring: Sentry Developer (free, 5k errors), plus an uptime check (Better Stack or UptimeRobot free) | 0 | [sentry.io/pricing](https://sentry.io/pricing/), [betterstack.com](https://betterstack.com/pricing), [uptimerobot.com](https://uptimerobot.com/pricing/). Both free tiers say "personal/hobby"; Sentry Team is $26–29 |
| Email: Resend (setup reminders) | 0 | Free tier, **not verified** today |
| Transcription | 0 | whisper.cpp in the box (ADR-0014); in the box line |
| Embeddings (exception 2) | 0.05 | Above |
| **Fixed lines, total** | **52.45** | |
| **Boat** (boxes and browser VMs): the $20 plan, which comes back in full as sandbox time | **max(20, compute)** | [pricing](https://docs.boat.dev/pricing.md): `small` $0.018/h, `default` $0.036/h, billed per second, $0 while stopped, egress free, 10 named snapshots free. [limits](https://docs.boat.dev/limits.md): $20 plan 200 starts a day (12/min, 60/h), 100 at once; $100 plan 840 a day |

**Counted exceptions (not in the totals below; add them if chosen):**

| Exception | $/month | Note |
|---|---|---|
| **Composio Pro** (+ Zero Data Retention at $0.0001 per call) | +29 (+~1) | ADR-0019 says "Pro + ZDR before the first real user". Hobby ($0, 100k calls) covers 50–100 users by volume, but Composio's page doesn't say whether Hobby may serve production users. **This one line puts the total over budget. Needs a decision** |
| Staging (t4g.small office hours + 20 GB gp3; ADR-0012) | +6.5 | Or none until there is a second developer |
| The `fast` role, if built with a Rift key (exception 3) | +12–24 | Not built |

### Totals

Fixed lines plus Boat, with the adaptive warm window defaults (10 / 2 / 1 min, below):

| Users | Households | Box hours/mo | Box compute | Boat bill | Starts/day (limit 200) | **Total** | Same with the old fixed 10-min window |
|---|---|---|---|---|---|---|---|
| 50 | 20 | 698 | $16.52 | $20.00 | 139 | **$72.45** | $73.40 (138 starts/day) |
| 50 | 25 | 740 | $17.51 | $20.00 | 149 | **$72.45** | $74.61 (148 starts/day) |
| 100 | 40 | 1,397 | $33.05 | $33.05 | 279 ⚠ over | $85.50 before the cap (see below) | $94.34 (277 starts/day) |
| 100 | 50 | 1,481 | $35.01 | $35.01 | 298 ⚠ over | $87.47 before the cap | $96.77 (296 starts/day) |

**Budget left for box compute after the fixed lines:** $70 − $52.45 = **$17.55**. That is less than Boat's $20 floor. So any month on the $20 plan costs **$72.45**, and box compute is free up to $20 (it comes back as sandbox time) and costs extra above that. The fleet cost cap (`BOX_MONTHLY_BUDGET_USD`, default 20) therefore aims at exactly that $20 of credit.

**What this says:**

1. **At 50 users the stack lands at ≈ $72.45 at list price, about $2.50 over the soft ceiling.** All of it is fixed lines: box compute ($16.50–17.50) fits inside the Boat plan's returned credit. To get under $70:
   - The team's AWS Activate credits (DEC-6) make the $43 of AWS lines $0 in cash while they last.
   - A 1-year Compute Savings Plan or reserved t4g.medium cuts EC2 by about 30–40%. That figure is from memory, **not verified** today.
   - Dropping the public IPv4 (IPv6-only egress) is untested with WhatsApp, Boat and Composio.
2. **At 100 users the $20 Boat plan does not work. Starts bind, not dollars.** At ~7.75 conversations per household per day, 40–50 households need 280–300 cold starts a day, against the plan's 200. No warm window fixes that: 30-minute windows still need ~250 a day. The cost cap holds compute near $20 (at the 1-minute floor, compute is $11–12), but once the 200 are used up Boat refuses starts with 429 and messages wait.
   - The options are Boat's $100 plan (840 starts a day; total ≈ **$152**) or extra organisation seats. Boat multiplies limits per seat, but the seat price is **not found**.
   - Lower real usage changes this. At 1.5 conversations per user per day, 40 households fit in 198 starts a day and the total is ≈ $75. **Needs a decision before 100 users.** Measure starts per household in the first weeks.
3. Composio Pro (+$29) is the largest discretionary line. With it, the 50-user total is ≈ $101.

**Box-hours spent on this estimate's live measurements (2026-10-18):** about 0.5 `small`-hours and ~20 starts (≈ $0.01). Every test sandbox was deleted.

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
node scripts/cost-model.mjs --set boat.planUsd=100 --set boat.startsPerDay=840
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
