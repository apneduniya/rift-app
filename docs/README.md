# Rift documentation

Start here. Each document has one job; the table says which to read for what.

| Read this | When you need | Status |
|---|---|---|
| [product/prd.md](product/prd.md) | What Rift is, for whom, what v0 must do, success metrics | Draft for review |
| [product/permissions.md](product/permissions.md) | Tables: when Rift acts vs asks, permission scopes, where and how it asks | Draft for review |
| [architecture/overview.md](architecture/overview.md) | How the system works: containers, flows, data model, deployment | Proposed |
| [adr/](adr/README.md) | Why each technical choice was made (30 ADRs; 0030 is reading a parent's own WhatsApp) | 2 Accepted (0002 pending founders' risk sign-off), 17 Proposed |
| [security/threat-model.md](security/threat-model.md) | Assets, trust boundaries, threats, mitigations | Draft |
| [engineering/conventions.md](engineering/conventions.md) | How we write, test and merge code | Draft |
| [engineering/whatsapp-live.md](engineering/whatsapp-live.md) | Running the local stack on real WhatsApp: pairing, allowlist, personal-number risks | Draft |
| [engineering/cost-model.md](engineering/cost-model.md) | What v1 costs per month at 30 and 100 users, and how to keep it lean | Estimate |
| [engineering/public-dev-testing.md](engineering/public-dev-testing.md) | Letting a teammate test your local stack through a Cloudflare Tunnel | Current |
| [engineering/ops-runbook.md](engineering/ops-runbook.md) | Images, the migration wrapper, CloudWatch alerting and what to do when each alarm fires | Draft |
| [engineering/box-manager.md](engineering/box-manager.md) | Household boxes: modes (local, shared, Boat), settings, Boat template, operating, spike checklist | Draft |
| [engineering/ci-runner.md](engineering/ci-runner.md) | The self-hosted GitHub Actions runner CI runs on (Contabo VPS, user `ci`, rootless Docker): setup, capacity, operating it | Current |
| [design/otie-ui-integration.md](design/otie-ui-integration.md) | How Shaurya's approved Otie UI maps onto `apps/web`: buckets per route and state, decisions, CSP and layout constraints, foundation plan, work packages | Draft for review |
| [design/otie-ui-prototype/](design/otie-ui-prototype/) | Read-only reference copy of the Otie prototype (pinned at `1c8a311`, never served); see [design/README.md](design/README.md) | Reference |
| [open-questions.md](open-questions.md) | Decisions still needed, who owns them, what they block | Live |
| [glossary.md](glossary.md) | Terms used across the docs | Live |
| [research/competitors.md](research/competitors.md) | 19 products profiled, positioning, gaps | Current (2026-10-11) |
| [research/platform-constraints.md](research/platform-constraints.md) | WhatsApp, Google, model-provider and privacy-law constraints, with sources | Current (2026-10-11) |
| [research/oss-landscape.md](research/oss-landscape.md) | ~60 open-source projects, licences, what to reuse | Current (2026-10-11) |
| [research/open-instinct-comparison.md](research/open-instinct-comparison.md) | Two open-source Instinct clones vs Rift: what we took, what their flaws confirm | Current (2026-10-11) |
| [research/permissions-comparison.md](research/permissions-comparison.md) | Rift's permission system vs 9 agents, gaps, proposed adjustments | Current (2026-10-11) |
| [research/approvals-research.md](research/approvals-research.md) | When 14 agents ask vs act; the basis of ADR-0010 | Current (2026-10-11) |
| [research/vault-import-research.md](research/vault-import-research.md) | How agents take passwords/cards; import design; vendor check | Current (2026-10-11) |
| [research/sources.md](research/sources.md) | Where the inputs came from (Notion pages, lecture, research runs) | Current |

## Sources of truth

| Topic | Canonical home |
|---|---|
| Product scope and screens | Notion: Product direction, Screen Reviews (summarised in the PRD) |
| Decisions (what, who) | Notion: Rift Decisions Log (`DEC-##`) |
| Technical rationale (why, how) | This repo: `docs/adr/` |
| Tasks and delivery | Notion: Rift Build Board (`RIFT-##`); bugs in GitHub issues (`OT-###`, [workflow](engineering/workflow.md)) |
| Code | This repo |

## Reading order for a new engineer or coding agent

1. [PRD](product/prd.md) §1–6 (20 min)
2. [Architecture overview](architecture/overview.md) (20 min)
3. ADRs [0002](adr/0002-messaging-channel.md), [0004](adr/0004-agent-runtime.md), [0006](adr/0006-durable-execution.md), [0010](adr/0010-action-policy-and-approvals.md)
4. [Engineering conventions](engineering/conventions.md)
5. [Threat model](security/threat-model.md)
