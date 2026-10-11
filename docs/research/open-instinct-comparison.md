# Open-source Instinct clones vs Rift

> Status: Current · 2026-10-11 · Full reviews: [open-instinct](open-instinct-review.md) (mariagorskikh) · [OpenInstinct](openinstinct-merit-review.md) (Merit Systems). Both MIT. Read-only review; key claims spot-checked against the code.

Both repos clone Instinct: a personal agent you text, with apps, a browser and a wallet. They confirm Rift's direction (per-user isolation, approvals, vault, skills) and show where shortcuts go wrong. Neither is production-ready by its own account.

## At a glance

| | open-instinct (mariagorskikh) | OpenInstinct (Merit Systems) | Rift (docs) |
|---|---|---|---|
| Maturity | v0.1, 38 commits in 5 days, ~830 unit tests, no evals | 160 commits since 2026-09-01, ~400 unit tests, 28 agent evals + browser benchmark (not in CI); README: "not software intended for production use" | Design phase |
| Channel | iMessage/SMS/email via Inkbox (shared line) | iMessage via Linq + web chat | WhatsApp (Baileys, Rift-owned number) + web chat |
| Agent runtime | Pi loop in one Maritime micro-VM per person, with a desktop | Vercel Eve (Apache-2.0) on Vercel; browser subagent on Kernel cloud browsers | Unmodified Claude Code/Codex on the user's own plan in a per-user Firecracker box; control plane on DBOS |
| Models | Operator's Anthropic key copied into every VM | Vercel AI Gateway | User's own plan; Rift keys for onboarding/fast tasks |
| Apps | Composio (operator key in each VM) | Own Google Workspace tools | Own Google integration via toolhost |
| State | JSON files on one disk | Neon Postgres, no RLS | RDS Postgres with RLS |
| Approvals | Policy table; **owner tier sends email and writes calendar with no approval** (`packages/core/src/policy.ts:40-45`) | **Tool approvals removed** on 2026-10-02 (commit `4cf6404`), kept only for Link purchases | Default matrix + scoped standing grants, consent decided by code, taint and auto-review never relax (ADR-0010, revised after [approvals research](approvals-research.md)) |
| Vault | — | Encrypted vault, CDP autofill, masked screenshots; one installation-wide key | Separate vault service, per-item KMS keys, separate browser VM, outgoing redaction block (ADR-0017/0018) |
| Payments | Stripe Link one-time card — **card number and CVC returned to the model as tool text** (`packages/payments/src/tools.ts:303-322`) | Stripe Link with merchant/amount checks; stored vault cards not site-bound | No stored cards in v1; payment links (ADR-0017) |
| Other people | Six trust tiers + agent-to-agent protocol | Group messages from a verified user (inferred) | Households, group rules (ADR-0002 §7) |

## What we take (applied to the docs on 2026-10-11)

| # | Take | From | Where it landed |
|---|---|---|---|
| 1 | Bind each approval to a hash of the exact tool arguments; single use; no settling approvals from or into a group | open-instinct `runtime.ts` / approvals | [ADR-0010](../adr/0010-action-policy-and-approvals.md) §4 |
| 2 | Group turns run with a per-participant transcript at the lowest trust level present | open-instinct | [ADR-0002](../adr/0002-messaging-channel.md) §7 |
| 3 | Structured scheduled-run outcome: `nothing_to_report` / `result` (normal or time-sensitive) / `blocked` (user action needed) feeding the notification gate | OpenInstinct `shared/schedules/outcome.ts` | [ADR-0006](../adr/0006-durable-execution.md), overview §6.2 |
| 4 | **Workstreams** memory: ongoing jobs with objective, status, next step, sourced observations, revision-checked saves | OpenInstinct `shared/workstreams/schema.ts` | [ADR-0008](../adr/0008-memory-architecture.md) |
| 5 | Parked browser tasks that a new user message can redirect or cancel without losing state | OpenInstinct browser subagent | [ADR-0018](../adr/0018-agent-browser.md) |
| 6 | Eval suite shape: deterministic checks first, injection canaries, isolated DB per eval; a fixed browser benchmark with A/B comparison | OpenInstinct `evals/` | [ADR-0013](../adr/0013-observability-and-evals.md) |
| 7 | Custom lint rules for layer boundaries and banned patterns | OpenInstinct `tools/oxlint` | [conventions](../engineering/conventions.md) §2 |
| 8 | `skills/<name>/SKILL.md` format, which Claude Code reads natively; allow the CLI's skill tool in the box | open-instinct `skills/` | [ADR-0016](../adr/0016-agent-box-runtime.md) §5 |
| 9 | CDP autofill filler and login detection as a starting point for the browser-VM filler (MIT; keep the notice) | OpenInstinct `agent/subagents/browser-agent/lib/autofill/native.ts`, `login.ts` | ADR-0018 |
| 10 | Time-zone-safe schedule maths | OpenInstinct `shared/schedules/timing.ts` | ADR-0006 (reference) |
| 11 | SSRF guard for any URL-taking tool; signup rate limits | open-instinct `net-guard.ts`, gateway | Threat model T27 |
| 12 | "What Rift is told" (prompt layers with their source) and "what did you do today" audit views | open-instinct | PRD §6.8 (P1) |
| 13 | Phone parsing with a region default (their helper turns a 10-digit Indian number into +1) | open-instinct review finding | Conventions §2 |

## What their weaknesses confirm in Rift's design

- **Shared operator keys inside user VMs** (open-instinct `packages/gateway/src/provision.ts:113-127`) — the same class as Rift's RIFT-1 audit finding. Rift keeps Google tokens in the toolhost and puts no Rift secrets in boxes (ADR-0016).
- **Secrets reaching the model**: card data as tool text (open-instinct); arbitrary Playwright, clipboard reads and unscrubbed snapshots in the same browser agent that fills secrets (OpenInstinct). Rift fills in a separate browser VM and blocks outgoing payloads that contain a secret (ADR-0018).
- **Approvals removed or skipped for the owner** in both. Rift keeps approvals for every outward action, decided by code.
- **No RLS, content in telemetry, one installation-wide vault key, indefinite third-party browser sessions** (OpenInstinct). Rift: RLS, no content in telemetry, per-item KMS keys, task-scoped sessions.
- **Untrusted app output unwrapped; scheduled jobs with full owner power** (open-instinct). Rift fences untrusted content and limits untrusted-only turns (ADR-0010 §4).

## Vendors and features: revisited against what competitors actually do (2026-10-11)

Policy: if a competitor does it and Rift can do it safely, Rift may. Findings from [vault-import-research.md](vault-import-research.md):

| Item | Who uses it | Safe for Rift? | Decision |
|---|---|---|---|
| **Bulk password import (CSV)** | No consumer agent documents it (Instinct, Muse, Grok Bot, Dots, Claude, Gemini, Town, Lindy, Fo all add logins one at a time); only the OpenInstinct clone, which sends plaintext rows to its server | Yes, with browser-side parsing and encryption, nothing selected by default, a deny-list, a YES gate | **Adopted as P1** with a safer design than the clone ([ADR-0017](../adr/0017-vault.md) §Import) |
| 1Password agent autofill | Announced by Instinct and Muse; early access via Browserbase; beta in Claude | Yes once partner access exists | Next (partnership needed) |
| Bitwarden Agent Access | — | Alpha, "not recommended" for production; example returns plaintext to the agent | Watch |
| Stripe Link agent wallet | Instinct, Muse, both clones | Payments **US and Canada only** | Not available to SG/IN users today |
| Shopify checkout handoff (`continue_url`) | Muse (Shop Pay) | Yes — user pays on the merchant page | Fits v1 payment-link approach |
| Composio connectors | open-instinct, OpenPoke | Only self-hosted or with customer-managed keys in ap-southeast-1; cloud is US | Possible later via ADR; Google stays direct |
| Kernel / Browserbase cloud browsers | OpenInstinct; 1Password partner | Both have Singapore regions | Not needed: Rift runs its own browser VMs (ADR-0018); Browserbase may be needed for 1Password early access |
| Linq (iMessage), Inkbox (numbers/email) | The clones | US lines/numbers only | Not applicable to SG/IN WhatsApp users |
| Eve (Vercel agent framework, Apache-2.0) | OpenInstinct | Yes licence-wise | Not needed: Rift's agent is the user's own Claude Code/Codex in a box |

## Open

- **People other than the user** (open-instinct's six trust tiers and agent-to-agent protocol): Rift has households and groups but no capability table for drivers, helpers, friends or other agents. Logged as [Q21](../open-questions.md).
