# Open questions and decisions needed

> Status: **Live** · 2026-10-11 · Resolve in the Notion Decisions Log, then update the linked doc/ADR. Ordered by what blocks building.

| # | Question | Why it matters | Owner | Blocks | Links |
|---|---|---|---|---|---|
| Q1 | **Bring-your-own Claude Code / Codex (DEC-2):** direction set — backend generates the provider login link, the user connects, Rift runs their agent on that session (ADR-0005). Open: (a) runtime designed as ADR-0016 (Proposed) — substrate spike is Q15; (b) founders' sign-off on provider-terms risk (Anthropic's text covers hosting unmodified Claude Code, not a third-party agent driving it; Codex hosted use is waitlist-gated); (c) **deferred, not blocking (Adarsh, 2026-10-12): build the sign-in link flow with our own driver now, revisit later** — Claude one-time code hand-off: Anthropic forbids intermediating Claude.ai credentials — ask whether a box-served paste page (code never touches Rift's control plane) is acceptable (ADR-0016 §3) | Runtime architecture and compliance | Adarsh (a), founders (b) | M1 | [ADR-0005](adr/0005-model-access-and-routing.md) |
| Q2 | **DEC-5 pricing:** set Rift's own model cost ceiling per user (onboarding, internal tasks, any fallback) | Budgets and degradation thresholds | Shaurya | M3 | [ADR-0005](adr/0005-model-access-and-routing.md), DEC-20 |
| Q3 | **Log the scope clarification in Notion:** general agent from v0, ICP and feature focus = families, lifestyle as general help (clarified 2026-10-11; amends the 5 Oct sync and DEC-15) | Keeps Notion and PRD aligned | Shaurya | — | [PRD §6](product/prd.md#6-experiences-and-requirements-v0) |
| Q4 | **DEC-6:** create `rift-staging` / `rift-prod` AWS accounts | Hosting | Founders + Adarsh | M0 | [ADR-0012](adr/0012-hosting-and-environments.md) |
| Q5 | **Google verification:** create `rift-dev` / `rift-prod` GCP projects; confirm Calendar scope classification in Cloud Console; book CASA assessor | Gmail features and the 100-user cap | Adarsh | M2, M4 | [ADR-0009](adr/0009-google-integration.md) |
| Q6 | **Founders' sign-off on the WhatsApp ToS risk** of running Rift on Baileys (ADR-0002 is accepted technically only), with a legal read on ToS exposure and Meta §4.7 | SOP: risk calls go to both founders; DEC-2 is no longer a valid precedent | Founders | M1 go-live | [ADR-0002](adr/0002-messaging-channel.md) |
| Q7 | **Number plan — v1 decided:** one bought number, shared by all agents, no standby (Adarsh, 2026-10-11). Open: warm-up schedule before wave 1, and when to add a standby | Ban blast radius | Shaurya + Adarsh | M1 | RIFT-14, RIFT-47, [ADR-0002](adr/0002-messaging-channel.md) |
| Q8 | **Third-party messaging (driver/helper):** opt-in message, shared group, or parent sends Rift's draft | FM-5 and ban rules | Adarsh (spike RIFT-31) | M2 | RIFT-31 |
| Q9 | **STT vendor** after bake-off | Voice notes P0 | Adarsh | M1 | [ADR-0014](adr/0014-voice-and-media-pipeline.md) |
| Q10 | **Children's data** in parents' school mail under DPDP s.9 (tracking/monitoring of children) | Family mail features in India | Founders (counsel) | M4 in India | [threat model T15](security/threat-model.md) |
| Q11 | **Assistant name and voice** (Otie is a working name); mascot is not P0 | Copy and onboarding | Shaurya | M1 copy | PRD ON-9 |
| Q12 | **Observability backend** (CloudWatch/X-Ray vs Grafana Cloud) | Ops | Adarsh | M0 | [ADR-0013](adr/0013-observability-and-evals.md) |
| Q13 | **Retention defaults** for email bodies, voice audio, transcripts | Privacy notice | Founders + Adarsh | M1 | [ADR-0007](adr/0007-data-platform.md) |
| Q15 | **Box runtime spike (self-hosted Firecracker, decided 2026-10-11):** jailer + vsock + egress proxy on one nested-virt host; Claude Code and Codex sign-in in a VM; measure boot/assign/first-token latency and memory; nested vs `.metal` cost | Proves ADR-0016 before the fleet build; managed fallback if it misses | Adarsh | M1 | [ADR-0016](adr/0016-agent-box-runtime.md) |
| Q16 | **When a user's plan hits its limit or signs out:** pause, answer on Rift's onboarding model, or a Rift-paid fallback with a budget | User experience and Rift cost | Founders + Adarsh | M1 | [ADR-0016](adr/0016-agent-box-runtime.md), DEC-20 |
| Q17 | **Google data in boxes — decided (c) accept the risk** (Adarsh, 2026-10-11): Gmail/Calendar-derived content may enter users' own Claude/ChatGPT sessions, which train by default. Open: founders' sign-off; wording of the opt-out nudge and consent text; how to present this in Google's verification | Google verification/CASA outcome | Founders + Adarsh | M2 | [ADR-0016](adr/0016-agent-box-runtime.md), [ADR-0009](adr/0009-google-integration.md) |
| Q18 | **Vault product calls (Shaurya):** cards after logins; ask first use per site vs before each use; never view a saved password again; 1Password not in v1 (brief recommendations, reflected in ADR-0017 as defaults) | Vault UX | Shaurya | M2b | [ADR-0017](adr/0017-vault.md) |
| Q19 | **Wallet partner for cards (Next):** Stripe Link's agent wallet pays only in the US and Canada (verified 2026-10-11), so SG/IN need another partner; until then payment links and merchant checkout handoff | Payments roadmap | Founders | Next | [ADR-0017](adr/0017-vault.md) |
| Q20 | **Gmail at Google sign-up before verification:** sign-up asks Gmail from day one (Adarsh, 2026-10-11); until verification + CASA, either keep total Google accounts under the lifetime cap of 100 for wave 1 (users see Google's "unverified app" warning) or ship sign-up with Calendar only (`signup_gmail` flag off) | Mail part of first run before CASA | Adarsh + Shaurya | M2 | [ADR-0009](adr/0009-google-integration.md), PRD §6.1a |
| Q21 | **People and agents tiers — adopted** (Adarsh, 2026-10-11; ADR-0010 §5a): confirm the default table (household adult, family, helper, friend, contact, unknown) and the helper rules for pickups | Groups, third-party messaging, future agent-to-agent | Shaurya | M2 | [ADR-0010](adr/0010-action-policy-and-approvals.md), [permissions.md](product/permissions.md) |
| Q22 | **Approval leniency (revises DEC-17):** adopt ADR-0010's default matrix, standing grants, routine pre-authorisation, dictated sends without a card, and typed slots for untrusted-triggered routines (Option B; Option A strict is the fallback) | Interruptions vs safety; product default | Shaurya (new DEC) + Adarsh | M1 | [ADR-0010](adr/0010-action-policy-and-approvals.md) |
| Q23 | **Vault import (P1) details:** deny-list and whether users can override it; YES gate wording; row limit; copy for the "use the portal next time" nudge when a file arrives in WhatsApp | Bulk import safety | Shaurya + Adarsh | M2b | [ADR-0017](adr/0017-vault.md) §Import |
| Q24 | **Connector vendor (DEC-9):** Composio recommended (ADR-0019) — confirm; which apps get our own OAuth apps first; when to move to Enterprise (customer-managed keys / VPC in ap-southeast-1) | Cost, data residency | Adarsh + Shaurya | P1 apps | [ADR-0019](adr/0019-app-connectors.md) |
| Q25 | **Maritime for v1 boxes:** confirm hosting region, DPA and sub-processor terms; confirm the unmodified Claude Code / Codex sign-in works inside a Maritime machine (spike replaces Q15 for v1) | Data residency disclosure; v1 runtime | Adarsh | M1 | [ADR-0016](adr/0016-agent-box-runtime.md) §6a |
| Q14 | **First paid-release outcomes** (DEC-19) | Pricing, scope | Shaurya | M3 | DEC-19 |

## Decided on 2026-10-11 (to log in Notion)

- Clean rewrite in a new repo; no code from the previous rift-app or the Warocky fork (Adarsh).
- v0 = general agent; ICP and feature focus = families; lifestyle tracking is general help, not a pillar (clarified by Adarsh for the founders; log per Q3).
- ADRs hold technical rationale; Notion stays canonical (ADR-0001).
- Users' own Claude Code / Codex accounts run their agent in per-user boxes — on Maritime for v1 (budget), Rift's own Firecracker fleet later (ADR-0005, ADR-0016).
- v1 infrastructure: one t4g.medium + Postgres on it + Cloudflare + Maritime, ≈ $60/month, with worst-case protections (ADR-0012, cost-model).
- Google data may enter boxes; risk accepted pending founders (Q17).
- Vault (logins, personal details; no stored cards) and the agent browser ship in v1 as briefed (ADR-0017, ADR-0018).
- Approvals more lenient: default matrix, standing grants, routine pre-authorisation (ADR-0010 revised; Shaurya's DEC pending, Q22).
- Vault bulk import from password-manager exports as P1, browser-side encrypted (ADR-0017).
- Automations never block on permission: capability manifest + mode (Do it / Draft for me / Just tell me); out-of-scope steps drafted or skipped and reported (ADR-0010 §3). Session grant added. Spend policy deferred (no payments in this build).
- Automations (routines, recipes, first-run read) run on the user's own plan, with Rift's small model as fallback (ADR-0005).
- WhatsApp channel: Rift-owned number on Baileys, WhatsApp-only in v1 (no web chat, no passkeys; reverse OTP + required Google sign-in), groups via the Rift number (ADR-0002) — accepted technically by Adarsh; founders' risk sign-off is Q6.
