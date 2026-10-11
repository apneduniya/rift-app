# v1 cost model (closed beta)

> Status: **Estimate** · 2026-10-11 · Owner: Harshith · Prices: AWS Singapore (ap-southeast-1), on-demand, USD. **Verified** from the AWS price list / ec2.shop on 2026-10-11: Fargate, RDS, EC2 m7i/c7i/r7i, t4g. **≈ approximate** (from memory, check in the AWS calculator): NAT gateway, ALB, WAF, KMS, Secrets Manager, CloudWatch, EBS, Route 53. Usage numbers are assumptions, stated inline.

## v1 build (chosen 2026-10-11): ≈ $60/month infrastructure

One EC2 t4g.medium in Singapore (control plane + Postgres, $31 verified) + Cloudflare free + Maritime for boxes ($20 Starter) + KMS/S3/IP/backups (≈ $10). Details: [ADR-0012](../adr/0012-hosting-and-environments.md) "v1 deployment", [ADR-0016 §6a](../adr/0016-agent-box-runtime.md).

**Scenarios.** Best = ≤20% of users active at peak, few voice notes, users' plans never run out. Worst = ~40% active at peak, heavy voice and browser use, some users on Rift's fallback model (capped).

| Users | Infrastructure best | Infrastructure worst (with concurrency cap) | Usage best | Usage worst (with caps) |
|---|---|---|---|---|
| 10 | $60 | $140 (Maritime Growth) | ≈ $28 | ≈ $65 |
| 30 | $75 | $140 | ≈ $34 | ≈ $145 |
| 100 | $140 | $171 (larger server; queue instead of Scale plan) | ≈ $96 | ≈ $470 |
| 300 | $640 (Maritime Scale) | ≈ $640 + queueing | ≈ $160 | ≈ $1,375 |

Maritime plans (pricing page): Starter $20 (20 machines, 5 awake), Growth $100 (100, 25 awake), Scale $500 (500, 60 awake); extra machines $1.50 / $1.25 / $1.00. Server sizes above 4 GB are scaled from the verified t4g.medium price. SIM: v1 uses the one number the team has already bought, shared by every user's agent (ADR-0002); its WhatsApp account lives on a phone with an active SIM/eSIM plan, so the only ongoing cost is keeping that plan active (≈ S$10–20/month). A standby number is a later addition.

**Worst-case protections (applied):**

| Protection | Where |
|---|---|
| Box concurrency cap at the plan's awake limit; extra turns queue (user messages first) or get a short fast-model reply; plan upgrades only by a person | ADR-0016 §6a, ADR-0006 |
| Rift fallback model capped at $1 per user per month + a global cap with alert | ADR-0005 |
| Voice transcription capped at 20 minutes per user per day | ADR-0014 |
| AWS Budgets alarms at $40 and $60; Maritime per-user spend cap | ADR-0012 |
| Composio stays on Hobby until 100k calls/month; then Pro + ZDR | ADR-0019 |

---

## Target layout (later): self-hosted fleet on ECS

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
