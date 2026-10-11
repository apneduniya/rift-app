# ADR-0012: Host on AWS ECS Fargate in ap-southeast-1 with infrastructure as code (CDK)

- **Status:** Proposed — depends on DEC-6 (rift-prod AWS account) being decided
- **Date:** 2026-10-11
- **Deciders:** Harshith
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
| Database | Postgres + pgvector on the same server; encrypted EBS gp3; continuous WAL backup to S3 (point-in-time restore) + daily snapshots; RLS unchanged |
| Edge | Cloudflare (free): DNS, TLS, firewall rules, DDoS, Tunnel — no open inbound ports; replaces ALB, AWS WAF and NAT gateway |
| Access | SSM Session Manager only; no SSH |
| Secrets | KMS (app + vault keys) and SSM Parameter Store SecureStrings |
| Boxes and browser VMs | Maritime (ADR-0016 §6a) |
| Staging | Same profile on a t4g.small, stopped outside working hours |

**Worst-case protections:** AWS Budgets alarms at $40 and $60 (email + chat); box concurrency cap and queueing (ADR-0016 §6a); per-user Rift-model fallback budget (ADR-0005); per-user voice-minute cap (ADR-0014); Maritime per-user spend cap. Recovery from server loss: restore from snapshot + WAL in a new instance (target < 60 min).

Move to the ECS layout when uptime needs, load or team size justify it.

## Consequences

- Positive: managed, boring infrastructure; credits apply; clear blast-radius separation.
- Negative: Fargate costs more per vCPU than EC2 at scale; acceptable for beta.
- Follow-ups: founders decide DEC-6; Harshith writes the deploy runbook; cost alarms per account.

## References

- Notion: DEC-6, RIFT-9, RIFT-29
- [Next.js deploying](https://nextjs.org/docs/app/getting-started/deploying) · [Self-hosting](https://nextjs.org/docs/app/guides/self-hosting)
