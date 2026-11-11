# ADR-0012: Host on AWS in ap-southeast-1 — one EC2 server for v1, ECS Fargate later — with infrastructure as code (CDK)

- **Status:** Accepted (Adarsh, 2026-10-11) — the v1 single-server profile is what we build now; the ECS layout is the target. Still needs DEC-6 (which AWS account). **Amended 2026-10-27:** the portal is hosted on Vercel (Adarsh; the design is [ADR-0031](0031-portal-on-vercel.md), Proposed; "As built 2026-10-27" below)
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** DEC-6 (Needs decision), RIFT-9 (stand up rift-prod), RIFT-29 (deploy runbook), RIFT-24 (session persistence)

## Context

DEC-6 recommends a dedicated `rift-prod` member account in ap-southeast-1, away from the founder's personal "golu" VM, because Rift processes other people's data. AWS Activate credits are available to the organisation. Users are in Singapore and India. The gateway needs one long-lived process per WhatsApp number; web and worker are stateless. Next.js self-hosting with Docker supports every feature; AWS Amplify is listed by Next.js as not verified.

## Decision

- **Accounts:** `rift-staging` and `rift-prod` member accounts under the founders' AWS organisation; IAM Identity Center access scoped per account; nothing Rift runs on personal machines or shared VMs.
- **Region:** ap-southeast-1 (Singapore) for all data at rest.
- **Compute:** ECS on Fargate.
  - `web`: ≥2 tasks behind an ALB.
  - `worker`: ≥2 tasks; scales on DBOS queue depth.
  - `gateway`: 1 task per number shard; deployment `minimumHealthyPercent: 0`, `maximumPercent: 100` (stop old before start new) plus a Postgres lease, so two sockets never own one number.
  - `toolhost`: ≥2 tasks behind an **internal** ALB, reachable only from box hosts' egress proxies; turn-token auth on every call, per-user rate limits, request size limits. (If the managed-provider fallback is ever used, it becomes public behind AWS WAF.)
  - `vault`: ≥2 tasks, the only role with decrypt on the vault KMS key; public only for the secure-form POST (separate origin, WAF); internal mTLS for fills (ADR-0017).
- **Box host fleet** (ADR-0016, also runs browser VMs per ADR-0018): EC2 Auto Scaling group of nested-virtualization instances (C8i/M8i/R8i) in private subnets across two AZs, immutable host image via EC2 Image Builder, SSM-only access; boxes are Firecracker micro-VMs on these hosts, not ECS tasks.
- **Data:** RDS PostgreSQL Multi-AZ (prod), automated backups + PITR; S3 with SSE-KMS; KMS customer-managed keys; Secrets Manager.
- **Network:** private subnets for tasks and RDS; NAT egress; ALB + AWS WAF on public endpoints; VPC endpoints for S3, KMS, Secrets Manager.
- **IaC:** AWS CDK (TypeScript) in `infra/`, one stack per environment. No console changes in prod without a board task (SOP rule).
- **CI/CD:** GitHub Actions → build images → push to ECR → deploy staging automatically on `main` → promote to prod manually via the runbook (RIFT-29). OIDC federation from GitHub to AWS; no long-lived keys.
- **Local dev:** Docker Compose (Postgres + pgvector), the four services, and a local box (Docker or Firecracker) running the box image; a dedicated test WhatsApp number per developer or a shared test number with documented access (RIFT-23).
- **Session persistence (RIFT-24):** resolved by ADR-0004 — no warm per-tenant containers, so no 2-hour warm-session trade-off.

### v1 deployment (budget ≈ $60/month infrastructure, decided 2026-10-11)

The ECS layout above is the target. v1 runs a single-server profile ([cost-model.md](../engineering/cost-model.md)):

| Piece | v1 |
|---|---|
| Control plane | One EC2 **t4g.medium** (2 ARM vCPU, 4 GB) in ap-southeast-1 running web, worker, gateway, toolhost and vault as separate containers (Docker Compose), each with its own IAM-scoped credentials; vault container alone can decrypt with the vault KMS key |
| Database | Postgres + pgvector on the same server, on its own encrypted EBS gp3 volume; continuous WAL backup to S3 (point-in-time restore) + daily snapshots; RLS unchanged |
| Observability | CloudWatch agent (CPU, memory, disk), external uptime check, Sentry for errors; metadata-only logs (ADR-0013) |
| Edge | Cloudflare (free): DNS, TLS, firewall rules, DDoS, Tunnel — no open inbound ports; replaces ALB, AWS WAF and NAT gateway |
| Access | SSM Session Manager only; no SSH |
| Secrets | KMS (app + vault keys) and SSM Parameter Store SecureStrings |
| Boxes and browser VMs | Boat (EU; ADR-0016 §6a) |
| Staging | Same profile on a t4g.small, stopped outside working hours |

**Worst-case protections (v1).** One server means one failure domain, so every failure below has a written, tested answer. Recovery targets: **RPO ≤ 5 minutes, RTO ≤ 60 minutes**.

| Worst case | Protection | Detection |
|---|---|---|
| **Cost runaway** | AWS Budgets alarms at $40 and $60; box concurrency cap + queueing (ADR-0016 §6a); Rift-model fallback cap $1/user/month + global cap (ADR-0005); voice cap 20 min/user/day (ADR-0014); Boat start-rate limits and concurrency cap; Composio Hobby limit (ADR-0019); plan upgrades only by a person | Budget email + team chat alert |
| **Server dies or is terminated** | EC2 auto-recovery on system status-check failure; whole server rebuildable from CDK + Compose in `infra/` (no hand-made state); runbook "rebuild from scratch" | CloudWatch status-check alarm; external uptime check on `/health` every minute |
| **Database corrupted or deleted** | Continuous WAL archiving to S3 (pgBackRest or WAL-G) + nightly base backup; S3 versioning + Object Lock (14 days) so a compromised server cannot delete backups; backup bucket readable only by the restore role | Backup-age alarm (> 15 min since last WAL) |
| **Restore never tested** | **Monthly restore drill** to a scratch instance; RLS and row counts checked; result logged | Drill overdue alert |
| **Disk full** | Separate EBS volumes for Postgres data and Docker; log rotation (Docker `max-size`); alarms at 70% / 85%; daily EBS snapshots (Data Lifecycle Manager, 7 kept) | CloudWatch agent disk alarm |
| **Out of memory (4 GB)** | Per-container memory limits; Postgres `shared_buffers`/connection limits sized for 4 GB; 2 GB swap; worker concurrency cap | Container OOM-restart alert |
| **WhatsApp session lost** | Baileys auth state lives encrypted in Postgres (ADR-0002), so it survives a rebuild via the DB restore; single socket owner by Postgres lease | Gateway disconnect alert after 2 min |
| **WhatsApp number banned** | ADR-0002 §5 ban response; users reachable by Google sign-in and email | Send-failure / logout signal |
| **Cloudflare Tunnel down** | `cloudflared` runs as two replicas; outbound-only so no open ports to fall back to | Cloudflare tunnel-health notification |
| **Boat outage** (fallback substrate: Fly.io Singapore) | Turns fall back to the Rift-keyed fast model with a short "I'll get back to you on this" and queue for the box; schedules stay in our DBOS | Box error-rate alert |
| **Provider (Anthropic/OpenAI) outage or user plan out** | Same fallback path, within the per-user cap (ADR-0005) | Error-rate alert |
| **Server compromise** | SSM-only access, no SSH, no open ports; automatic OS security updates; per-container IAM; vault key usable only by the vault container; images pinned by digest and scanned in CI | GuardDuty (free tier) findings |
| **Bad deploy** | Images tagged by commit; one-command rollback to the previous tag; migrations backward-compatible (expand → contract) | Error-rate alert after deploy |

Move to the ECS layout when uptime needs, load or team size justify it.

### As built (2026-10-22, deploy readiness)

Nothing is deployed yet (DEC-6 still open). In the repository, checked locally:

- **Images:** `apps/web/Dockerfile` (Next.js standalone, Node 24, non-root, health check) beside `apps/box/Dockerfile`. `VAULT_PUBLIC_URL` is a build argument (it is in the CSP), so there is one portal image per environment. Gateway, worker, toolhost and vault have no Dockerfile yet.
- **Alerting:** `infra/alarms.yaml`, plain CloudFormation rather than CDK for now (no CDK app exists yet; a later CDK stack includes it with `CfnInclude`). An SNS topic with email, the container log groups, and the alarms in [ops-runbook.md](../engineering/ops-runbook.md#alerting): own-WhatsApp 403 (ADR-0030), the Otie number's 403, halt and 2-minute disconnect, gateway and toolhost health, box start failures, migration failure, gateway memory. Signals come from log metric filters, a minute probe (`infra/probe/`, systemd timer, `docker exec` into the containers) and the migration wrapper `infra/scripts/migrate.sh`. ≈ $0.20 a month inside the CloudWatch free tier.
- **CI:** `.github/workflows/e2e.yml` runs `pnpm e2e:visual` and `pnpm e2e:vault` (one job each, in parallel) and the deterministic evals on pushes to `launch` and `main` and on PRs, outside `pnpm check`. Image build, ECR push and OIDC deploy are not built.
- **Not yet covered by alarms:** the status-check, disk, backup-age and budget rows of the table above. They need the server and its CDK/Compose definition first.

### As built (2026-10-24, staging on one EC2 host)

Staging runs on one server with Docker Compose: `rift-test-vm`, ap-southeast-1, Ubuntu 24.04, 2 vCPU, 8 GB. Everything is in `deploy/staging/`, and [its README](../../deploy/staging/README.md) is the runbook. It was checked locally with `local-proof.sh`; it has not yet run on the server.

- **Containers:**
  - Postgres 18 + pgvector (the host's Postgres 16 is not used; the migrations need `uuidv7`)
  - web, vault, gateway, worker and toolhost, one image each (Node 24, non-root, health checks)
  - a one-shot migrate job, run only through `infra/scripts/migrate.sh`
  - Caddy, the only container with published ports (80/443, Let's Encrypt), for four hostnames: the portal, the vault's form origin, shared pages, and the tools host (the toolhost's `/mcp` only, for boxes)
  - the WhatsApp simulator behind a Compose profile
- **Boxes:** one Boat sandbox per household from `otie-box-v4` (`BOX_MODE=boat`), as in production (Adarsh, 2026-10-24, replacing the same day's local boxes). The portal, worker and gateway hold the Boat key; boxes call back only `/mcp` on the tools host, with a turn token.
- **Networks:** Postgres is on an internal network with no route out.
- **Secrets:** Parameter Store `/rift/nonprod/*`, written to a root-only env file at each deploy; each service receives only the variables it reads.
- **Envelope keys:** four KMS keys (WhatsApp auth, box secrets, vault, school feeds).
- **Observability:** logs go to `/otie/staging/<service>` through the `awslogs` driver; the minute probe is unchanged.

**Deviations from the decision above.** They follow from the staging decisions (Adarsh, 2026-10-24: one server, Boat boxes, Caddy for HTTPS). The README lists the trade-offs:

- **Caddy on open ports 80/443 instead of a Cloudflare Tunnel**, with no WAF. The vault host serves its two form posts and, since school reads came on (2026-11-09), the browser runner's `/fill` and `/check-code`, which need a task token the worker signs for one read. The tools host serves only `/mcp`.
- **`RIFT_ENV` is `staging`**, so the code's production guards are off (staging uses Composio-managed auth). `deploy.sh` re-checks them instead: it refuses dev settings and requires KMS and the Boat key, org and template.
- **The template has no tools host in its egress list yet.** `otie-box-v4` allows only the providers' hosts. Staging uses its own template, `otie-box-v4-staging` (`otie-box-v4` plus the staging tools host and the 10-minute firewall refresh), which is not built yet: Boat refused the build with `402 billing_required` on 2026-10-27 (README, "On Boat, once", step 4).
- **One instance role for all containers** (IMDS hop limit 2). Any container can use the vault key, where this ADR wants only the vault container to.
- **School-portal reads are on** (`BROWSER_MODE=boat`, from Parameter Store) since 2026-11-09, **before** the legal check of the portals' terms (Adarsh and Shaurya; ADR-0025 §6 is still open and gates production).

### As built (2026-10-27, the portal on Vercel)

The portal (`apps/web`) and its shared pages move to **Vercel**, by [ADR-0031](0031-portal-on-vercel.md) (Adarsh, 2026-10-27). They run in the team `<team-slug>`, project `otie-portal`, functions in `sin1`, on `app.heyotie.com` and `share.heyotie.com`. **Postgres stays self-hosted on the server.** So do the vault, toolhost, gateway and worker. Applied on staging: the portal has served `app.heyotie.com` from Vercel since 2026-10-31 ([vercel.md](../../deploy/staging/vercel.md)).

- **What is exposed for it:**
  - **PgBouncer on the server's Elastic IP, port 6432**, open to the internet (Vercel has no fixed egress on our plan). TLS only, with a private CA; the portal verifies chain and IP. SCRAM. Only `rift_app` to `rift`, enforced in PgBouncer's HBA and again in Postgres's `pg_hba.conf` by PgBouncer's fixed address. Transaction pooling, at most 10 Postgres connections for all of Vercel, 200 clients. Postgres itself is still never published, and the superuser `rift` logs in only on the compose network.
  - **`POST /portal` on the tools host**, besides boxes' `/mcp`, through Caddy (1 KiB body). Each call is a portal-action token (HMAC, one member and one row, 60 s).
- **KMS:** the portal assumes the IAM role `otie-portal-vercel` with its Vercel OIDC token (production deployments of `otie-portal` only), limited to `GenerateDataKey` and `Decrypt` on the box-secret and school-feed keys. No static AWS key. The server's containers keep the instance role.
- **The server:** Caddy now serves two hostnames (vault, tools); the `web` container and its image are gone from staging, and `apps/web/Dockerfile` stays for self-hosting elsewhere. PgBouncer is a new 64 MB container. The `db` network has a fixed subnet (`172.30.53.0/24`).
- **DBOS:** the portal enqueues turns as `rift_app` through the pooler, with narrow grants the worker applies after each `DBOS.launch()`. It no longer uses the superuser.

**Deviations from the decision above:** the portal is not on ECS behind an ALB, nor behind Cloudflare. It is on Vercel's edge. The database port is a public, TLS-only, single-role endpoint, where this ADR has "private subnets for tasks and RDS". The trade-offs are in ADR-0031 and the staging README ("Security trade-offs", 9).

## Consequences

- Positive: managed, boring infrastructure; credits apply; clear blast-radius separation.
- Negative: Fargate costs more per vCPU than EC2 at scale; acceptable for beta.
- Follow-ups: founders decide DEC-6; Adarsh writes the deploy runbook; cost alarms per account.

## References

- Notion: DEC-6, RIFT-9, RIFT-29
- [Next.js deploying](https://nextjs.org/docs/app/getting-started/deploying) · [Self-hosting](https://nextjs.org/docs/app/guides/self-hosting)
