# Architecture Decision Records

ADRs hold the *why* of Rift's technical decisions. The Notion **Rift Decisions Log** stays canonical for *what* was decided and *who* decided ([ADR-0001](0001-record-architecture-decisions.md)). New ADR: copy [0000-template.md](0000-template.md), take the next number, open a PR.

| ADR | Decision | Status | Notion |
|---|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record technical decisions as ADRs linked to the Decisions Log | Accepted 2026-10-11 | to log |
| [0002](0002-messaging-channel.md) | WhatsApp on a Rift-owned number via Baileys, behind a channel adapter, WhatsApp-only in v1; groups via the Rift number | Accepted (technical) 2026-10-11 — founders' risk sign-off pending | amends DEC-11 |
| [0003](0003-monorepo-and-stack.md) | TypeScript monorepo (pnpm + Turborepo), Node 24 now, 26 after LTS | Accepted 2026-10-11 | DEC-8 (this repo) |
| [0004](0004-agent-runtime.md) | Own thin agent harness in a stateless worker; no OpenClaw; no per-tenant containers in the control plane | Accepted for now 2026-10-12 — narrowed by 0016 | RIFT-24 |
| [0005](0005-model-access-and-routing.md) | Users' own connected Claude Code / Codex accounts run their agent; Rift keys for onboarding and internal tasks | Accepted 2026-10-12 — provider-terms review deferred (Q1) | DEC-2, 5, 12 |
| [0006](0006-durable-execution.md) | DBOS Transact for workflows, queues, per-user schedules | Accepted 2026-10-11 | — |
| [0007](0007-data-platform.md) | Postgres (self-run v1, RDS later) + pgvector + Drizzle + RLS; KMS envelope encryption; S3 | Accepted 2026-10-12 | — |
| [0008](0008-memory-architecture.md) | Layered, sourced, bi-temporal memory on Postgres; chat review, trust/taint, group scope, nightly consolidation | Accepted 2026-10-12 | DEC-18 |
| [0009](0009-google-integration.md) | Direct Google integration, multi-account, push + reconciliation; start verification | Proposed | DEC-9, 13, 16 |
| [0010](0010-action-policy-and-approvals.md) | Permissions: one policy descriptor per tool, default matrix, scoped standing grants, automations never block; taint, auto-review and code-decided consent never relax | Accepted 2026-10-12 — Shaurya to log the DEC (Q22) | DEC-17 |
| [0011](0011-portal-web-app.md) | Next.js 16.4 portal: Cache Components, DAL, Better Auth; Otie UI adopted (amendment 2026-10-20, PR #17) | Accepted 2026-10-12 | DEC-3 |
| [0012](0012-hosting-and-environments.md) | AWS ap-southeast-1: one EC2 server for v1, ECS Fargate later; CDK | Accepted 2026-10-11 — DEC-6 pending | DEC-6 |
| [0013](0013-observability-and-evals.md) | OpenTelemetry from day one; every bug becomes an eval | Proposed | — |
| [0014](0014-voice-and-media-pipeline.md) | Media sub-workflow behind provider interfaces; STT by bake-off | Proposed | — |
| [0015](0015-identity-and-onboarding-linkage.md) | Identity by user-initiated messages; single-use codes and links | Accepted 2026-10-12 | DEC-1 |
| [0016](0016-agent-box-runtime.md) | Per-user box: unmodified Claude Code / Codex in an ephemeral micro-VM over a durable workspace; tools only via Rift's MCP toolhost | Accepted for now 2026-10-12 — v1 on Boat; driver = rocky-proxy fork | DEC-2 |
| [0017](0017-vault.md) | Vault: Rift can use a secret but never read it; separate vault service and KMS key; gateway redacts pasted secrets; no stored cards in v1 | Proposed — v1 scope chosen; Shaurya's 4 product calls pending | RIFT-4 (partly reversed) |
| [0019](0019-app-connectors.md) | Composio for third-party apps, called only from the toolhost; Google stays direct; Pro + Zero Data Retention | Proposed | DEC-9 |
| [0018](0018-agent-browser.md) | Agent browser in a separate per-task micro-VM via the toolhost; code fills secrets; redaction everywhere | Proposed — amends 0004 | — |
| [0020](0020-gpl-libsignal-runtime-dependency.md) | Accept GPL-3.0 libsignal as an unmodified, server-only runtime dependency of the WhatsApp gateway; CI licence check | Accepted 2026-10-12 | — |
| [0021](0021-family-roles-and-invites.md) | Family roles on household members (admin, co-admin, child, child profile); single-use invite tokens redeemed in the database | Proposed (built 2026-10-17) | to be logged |
| [0022](0022-live-pages-and-family-week.md) | Live pages from a stored page model at fixed, signed-in URLs; Family Week first (refresh in the toolhost, handovers through the policy) | Proposed (built 2026-10-18) | to be logged |
| [0023](0023-profile-scan.md) | Build the sign-up profile from the person's own mail and calendars, on their own AI plan (one box turn whose only tool is `profile_report`), as private candidates they confirm | Accepted 2026-10-18 (built) | to be logged |
| [0024](0024-school-page-sources.md) | School page from calendar links (sealed, SSRF-guarded fetch, no model), school mail (rules, then an isolated one-tool run on the parent's plan) and chat files | Proposed (built 2026-10-18) | to be logged |
| [0025](0025-vault-and-school-portal-browser.md) | Vault for children's school logins (vault service only holds the key; forms post to it directly) and school portal reads in a throwaway browser VM per task through the box provider interface; Flow E1 login checks on the parent's phone | Proposed (built 2026-10-18) — legal check of portal terms before real accounts in production; on for staging since 2026-11-09 (Adarsh, Shaurya) | to be logged |
| [0026](0026-separate-system-users-per-member.md) | Separate system users per member and chat group in the household box; a shared-plan run gets the access token from a root helper, never the owner's files; Codex kept to the asker's folder | Proposed (built 2026-10-18) | to be logged |
| [0027](0027-box-wake-snapshot-resume.md) | Faster box wake-ups on Boat: wake on the first message, take back a stopping box, an adaptive warm window under a fleet cost cap; memory snapshots (E2B, Fly, Daytona) compared, no vendor switch | Proposed (built 2026-10-18) | to be logged |
| [0028](0028-open-font-licence-for-self-hosted-fonts.md) | SIL OFL 1.1 allowed for font files only (Inter, Instrument Serif, Geist), unmodified and self-hosted through `next/font`; code licence policy unchanged | Accepted 2026-10-20 | to be logged |
| [0029](0029-trip-page.md) | Trip page as the third live page: stored trips, travellers and items per family behind `app_private` functions, filled from booking mail (`mail_recent`, tainted and fenced) and chat by `trip_save` and the `trip-page` routine v2; no Book or pay, no per-page sharing | Accepted (Adarsh, 2026-10-22) | to be logged |
| [0030](0030-read-own-whatsapp-chats.md) | A parent may link any WhatsApp they have in hand (their own, a child's shared with both parents, someone else's; no limit, amended 2026-10-22) as a read-only linked device (no send path) and pick groups Otie reads; stored in Postgres, read on demand in a tainted, fenced tool; unlink wipes keys and keeps messages; 60-day retention, explicit delete | Accepted 2026-10-21 (Adarsh) — legal check pending (Q26) | narrows DEC-16 |
| [0031](0031-portal-on-vercel.md) | The portal (and shared pages) on Vercel, `sin1`; Postgres stays on the server, reached through PgBouncer on a public port: TLS only with a private CA (verify-full), only `rift_app` (RLS), transaction pooling capped at 10 connections; the toolhost's `POST /portal` through Caddy; KMS through a Vercel OIDC role limited to two keys | Accepted 2026-10-27 | to be logged |
| [0032](0032-web-search-exa.md) | Web search and page reading through Exa, as two toolhost tools (`web_search`, `web_page`): read-only and auto, output fenced and the turn tainted; the key in the toolhost only; the boxes' own web tools stay off | Accepted 2026-10-31 | to be logged |
| [0033](0033-browser-for-bookings.md) | Otie checks availability and books on websites: a browser it drives by typed steps (refs from an AI snapshot, no scripts), one throwaway Boat VM per person made by the toolhost; code decides what commits, and `browser_submit` shows the site, button and every field on a card and presses only after a yes and only if the page is unchanged; never pays; public http(s) only | Accepted 2026-10-31 (site terms check owed) | to be logged |
| [0034](0034-mail-alerts-and-family-tasks.md) | Mail alerts: each person's mailboxes (work included) polled every 5 minutes through the toolhost; the model reads new mail on their own plan only when worth a box wake-up and reports typed slots (`mail_alert`, the first use of ADR-0010 §3); code files a family task for whoever handles the area and writes the message; work mailboxes stay with their owner | Accepted 2026-11-02 | to be logged |
| [0035](0035-owner-and-many-admins.md) | One owner, any number of co-admins, adults (new: own chat, no parent view) and children; any parent invites, promotes and demotes (never the owner); the owner hands the family over; 12 people with an account at most | Accepted 2026-11-04 | to be logged |
| [0036](0036-browser-auto-mode.md) | Browser auto mode by default: code rules first, then a small-model reviewer on the person's own plan that sees the request and the step (never the page) and can approve Otie's own browser steps; task sites; "Always for this site"; commitments keep their cards | Accepted 2026-11-12 (direction); amends 0010 §4 for browser steps; reviewer on the person's own plan (amendment 2026-11-12) | to be logged |
| [0037](0037-box-agent-update-in-place.md) | Update the box agent in place on create and on our own wake (hash-checked bundle, installer from the provider's code under the `repairSystem` lock, only when idle, rollback on failure), so agent fixes reach existing households without a re-fork; CLIs and OS still wait for the re-fork; files stay native (converted in the box) | Accepted 2026-11-13 | to be logged |

## How the ADRs fit together

```mermaid
flowchart LR
    A2["0002 Channel"] --> A4["0004 Agent runtime"]
    A15["0015 Identity"] --> A2
    A4 --> A5["0005 Models"]
    A4 --> A6["0006 Durable execution"]
    A4 --> A10["0010 Action policy"]
    A6 --> A7["0007 Data platform"]
    A8["0008 Memory"] --> A7
    A9["0009 Google"] --> A7
    A9 --> A10
    A14["0014 Media"] --> A5
    A11["0011 Portal"] --> A7
    A12["0012 Hosting"] --> A7
    A13["0013 Observability & evals"] -.-> A4
    A16["0016 Agent box runtime"] --> A4
    A5 --> A16
    A16 --> A10
    A26["0026 Users per member"] --> A16
    A27["0027 Box wake-ups"] --> A16
    A29["0029 Trip page"] --> A22["0022 Live pages"]
    A30["0030 Own WhatsApp (read)"] --> A2
    A30 --> A10
    A31["0031 Portal on Vercel"] --> A12
    A32["0032 Web search (Exa)"] --> A10
    A33["0033 Browser for bookings"] --> A18
    A33 --> A10
    A34["0034 Mail alerts & tasks"] --> A10
    A34 --> A24["0024 School pages"]
    A35["0035 Owner & many admins"] --> A21["0021 Family roles"]
    A31 --> A7
    A17["0017 Vault"] --> A18["0018 Agent browser"]
    A18 --> A16
    A17 --> A7
    A18 --> A10
    A3["0003 Monorepo & stack"] -.-> A11
```
