# Open-source landscape

> Status: Current · Researched 2026-10-11 (GitHub API + web) · Licences are the deciding filter: see section 4 before copying any code.

**Date of research:** 2026-10-11
**Method:** I pulled repo metadata live with `gh api repos/OWNER/REPO` (licence SPDX ID, stars, `pushed_at`, archived flag) and `.../releases/latest`. Wherever GitHub reported `NOASSERTION` or `none`, I read the licence file directly. I checked policy and news items with web search and by fetching Meta's terms.

**How to read the numbers:**
- Stars are rounded and were taken on 2026-10-11.
- "Last push" is the GitHub `pushed_at` value, which is not necessarily the last commit to the default branch.
- "Unknown" means I could not verify the item. Nothing in this document is estimated.
> **Research input, not a decision.** Recommendations below informed the ADRs; where they differ, the ADRs decide. In particular: durable execution is DBOS alone, not pg-boss ([ADR-0006](../adr/0006-durable-execution.md)); the worker is stateless with no per-shard warm sessions ([ADR-0004](../adr/0004-agent-runtime.md)); channel strategy is [ADR-0002](../adr/0002-messaging-channel.md).

---

## 0. The finding that changes the architecture: WhatsApp policy

Rift's core channel is a shared Rift WhatsApp number running a general-purpose AI assistant. Meta's terms now prohibit exactly that on the official platform.

**What the terms say.** Meta Terms for WhatsApp Business Platform, §4.7 "AI Providers" (page last modified 2026-09-23):
- Providers of "large language models, generative artificial intelligence platforms, general-purpose artificial intelligence assistants" are "strictly prohibited from accessing or using the WhatsApp Business Platform, whether directly or indirectly".
- The ban applies "when such technologies are the primary (rather than incidental or ancillary) functionality".
- The same section says "you may retain an AI Provider as your Solution Provider." That covers a business that uses an AI vendor for its own support bot. It does not cover Rift.

**Timeline.**
- New Business Platform users have been bound by the rule since 2025-10-15.
- All users have been bound since 2026-01-15.
- OpenAI (ChatGPT), Perplexity, Luzia and Poke were reported as affected and withdrew.

**Carve-outs.** Meta's "AI Providers" pricing page, updated 2026-05-12:
- Lists Italy, Brazil and EU/EEA country codes as markets where Meta is legally required to permit AI Providers, and charges per non-template message there.
- Several of those windows ended on 2026-05-12/13, and the page leaves their status after that unclear.
- **India (+91) and Singapore (+65) are not listed.**

**What this means for each WhatsApp path.**

| Path | Policy position | Blast radius if Meta acts | Notes |
|---|---|---|---|
| Shared Rift number on the **official Cloud API** | **Prohibited** under §4.7 for IN/SG users | Number or WABA disabled for every tenant | Fully compliant only if Rift becomes "ancillary" to some other business service. That is not Rift's product. |
| Shared Rift number on **Baileys/whatsmeow** (unofficial) | Breaks WhatsApp ToS (unofficial client); proactive sends are the riskiest pattern | **Single point of failure.** One ban takes every tenant offline at once. | Morning briefs, nudges and digests are unsolicited outbound messages. Vendor blogs claim proactive unofficial bots see far higher ban rates than reply-only bots. Those figures are vendor-sourced and unverified. |
| User's **own** WhatsApp linked as a device (Baileys/whatsmeow) | Also breaches ToS (unofficial client) | Only that user's account | Lower aggregate risk. The account owner still bears it, so explicit consent and a disclosure are needed. |

**What to do before building.**
1. Get a policy and legal read on Meta's terms (§4.7 plus the WhatsApp ToS) as they apply to Rift.
2. Design the channel layer so WhatsApp is one adapter among several: Telegram, iMessage via third-party relays, SMS, web chat and email.
3. Run the shared number as several rate-limited numbers so one ban does not take down every tenant.
4. Keep proactive volume low. Have users opt in to each routine, and prefer replies inside a conversation the user started.

---

## 1. Summary table

Abbreviations: Ap2 = Apache-2.0, ELv2 = Elastic-2.0.

| # | Category | Project | Repo | Licence (verified) | Stars | Last push | Lang | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | WhatsApp | Baileys | [WhiskeySockets/Baileys](https://github.com/WhiskeySockets/Baileys) | MIT | 11.3k | 2026-10-11 | JS/TS | **Pick** (TS stack) |
| 1 | WhatsApp | whatsmeow | [tulir/whatsmeow](https://github.com/tulir/whatsmeow) | MPL-2.0 (file-level copyleft) | 7.5k | 2026-10-07 | Go | Strong alternative / sidecar |
| 1 | WhatsApp | whatsapp-web.js | [wwebjs/whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js) | Ap2 | 22.7k | 2026-10-04 | JS | Avoid (headless Chromium per session) |
| 1 | WhatsApp | WAHA | [devlikeapro/waha](https://github.com/devlikeapro/waha) | Ap2 core; multi-session needs closed "Plus" | 7.6k | 2026-10-07 | TS | Reference / ideas |
| 1 | WhatsApp | Evolution API | [evolution-foundation/evolution-api](https://github.com/evolution-foundation/evolution-api) | **Custom** (Ap2 plus notice/logo conditions) | 9.8k | 2026-07-14 | TS | Amber; ideas only |
| 1 | WhatsApp | GOWA | [aldinokemal/go-whatsapp-web-multidevice](https://github.com/aldinokemal/go-whatsapp-web-multidevice) | MIT | 4.9k | 2026-10-08 | Go | Reference (whatsmeow REST wrapper) |
| 1 | WhatsApp | Cloud API Node SDK (Meta) | [WhatsApp/WhatsApp-Nodejs-SDK](https://github.com/WhatsApp/WhatsApp-Nodejs-SDK) | Meta platform licence | 0.3k | 2023-06 | TS | **Archived**; policy-blocked for Rift anyway |
| 1 | WhatsApp | wppconnect | [wppconnect-team/wppconnect](https://github.com/wppconnect-team/wppconnect) | **LGPL-3.0** | 3.5k | 2026-10-11 | TS | Amber |
| 1 | WhatsApp | open-wa | [open-wa/wa-automate-nodejs](https://github.com/open-wa/wa-automate-nodejs) | **Hippocratic H-DNH 1.1** | 3.7k | 2026-10-11 | TS | Red |
| 2 | Agent runtime | Claude Agent SDK (TS) | [anthropics/claude-agent-sdk-typescript](https://github.com/anthropics/claude-agent-sdk-typescript) | **Proprietary** (Anthropic Commercial ToS) | 1.8k | 2026-10-09 | TS | Use as a dependency for the Claude path |
| 2 | Agent runtime | Claude Agent SDK (Py) | [anthropics/claude-agent-sdk-python](https://github.com/anthropics/claude-agent-sdk-python) | MIT (wrapper; CLI is proprietary) | 8.2k | 2026-10-09 | Py | n/a for a TS stack |
| 2 | Agent runtime | Vercel AI SDK | [vercel/ai](https://github.com/vercel/ai) | Ap2 | 27.2k | 2026-10-11 | TS | **Pick** (model layer + in-process loop) |
| 2 | Agent runtime | pi | [earendil-works/pi](https://github.com/earendil-works/pi) | MIT | 114k | 2026-10-11 | TS | Strong alternative / reference |
| 2 | Agent runtime | OpenClaw | [openclaw/openclaw](https://github.com/openclaw/openclaw) | MIT | 392k | 2026-10-11 | TS | Reference code (WhatsApp extension, gateway) |
| 2 | Agent runtime | Mastra | [mastra-ai/mastra](https://github.com/mastra-ai/mastra) | Ap2 except `ee/` (commercial) | 28.7k | 2026-10-11 | TS | Viable alternative |
| 2 | Agent runtime | LangGraph.js | [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs) | MIT | 3.3k | 2026-10-11 | TS | Heavier than needed |
| 2 | Agent runtime | OpenAI Agents SDK (JS) | [openai/openai-agents-js](https://github.com/openai/openai-agents-js) | MIT | 3.9k | 2026-10-10 | TS | OK; OpenAI-centric |
| 2 | Agent runtime | Letta | [letta-ai/letta](https://github.com/letta-ai/letta) → [letta-code](https://github.com/letta-ai/letta-code) | Ap2 | 25.1k / 3.6k | 2026-09-10 / 2026-10-11 | Py / TS | V1 server retired to `archive` branch |
| 2 | Agent runtime | Inngest AgentKit | [inngest/agent-kit](https://github.com/inngest/agent-kit) | Ap2 | 0.9k | 2026-04-29 | TS | Stale (last release 2025-11) |
| 2 | Agent runtime | nanobot | [HKUDS/nanobot](https://github.com/HKUDS/nanobot) | MIT | 49k | 2026-10-11 | Py | Reference |
| 2 | Agent runtime | Hermes Agent | [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | MIT | 253k | 2026-10-11 | Py | Reference (memory loop, cron, gateway) |
| 3 | Durable exec | pg-boss | [timgit/pg-boss](https://github.com/timgit/pg-boss) | MIT | 4.0k | 2026-10-11 | TS | **Pick** (MVP) |
| 3 | Durable exec | DBOS Transact TS | [dbos-inc/dbos-transact-ts](https://github.com/dbos-inc/dbos-transact-ts) | MIT | 1.4k | 2026-10-09 | TS | **Pick** if durable multi-step workflows are needed |
| 3 | Durable exec | Graphile Worker | [graphile/worker](https://github.com/graphile/worker) | MIT | 2.4k | 2026-10-09 | TS | Alternative to pg-boss |
| 3 | Durable exec | Temporal | [temporalio/temporal](https://github.com/temporalio/temporal) / [sdk-typescript](https://github.com/temporalio/sdk-typescript) | MIT | 23.6k / 0.9k | 2026-10-10 | Go / TS | Over-scaled for beta |
| 3 | Durable exec | Trigger.dev | [triggerdotdev/trigger.dev](https://github.com/triggerdotdev/trigger.dev) | Ap2 | 16.5k | 2026-10-10 | TS | Good managed option |
| 3 | Durable exec | Hatchet | [hatchet-dev/hatchet](https://github.com/hatchet-dev/hatchet) | MIT | 8.1k | 2026-10-10 | Go | Viable |
| 3 | Durable exec | BullMQ | [taskforcesh/bullmq](https://github.com/taskforcesh/bullmq) | MIT | 9.5k | 2026-10-11 | TS | OK; adds Redis |
| 3 | Durable exec | Inngest (server) | [inngest/inngest](https://github.com/inngest/inngest) | **SSPL-1.0** (later Apache "future licence") | 5.9k | 2026-10-11 | Go | Red for self-host-and-copy; SaaS use OK |
| 3 | Durable exec | Restate (server) | [restatedev/restate](https://github.com/restatedev/restate) | **BSL-1.1** (self-host allowed, not as a public Restate service) | 4.5k | 2026-10-10 | Rust | Amber/red; SDK is MIT |
| 4 | Memory | pgvector | [pgvector/pgvector](https://github.com/pgvector/pgvector) | PostgreSQL licence (GitHub shows NOASSERTION) | 23.3k | 2026-10-08 | C | **Pick** (build own memory) |
| 4 | Memory | mem0 | [mem0ai/mem0](https://github.com/mem0ai/mem0) | Ap2 | 67k | 2026-10-09 | Py (+TS SDK) | Ideas / extraction prompts |
| 4 | Memory | Graphiti | [getzep/graphiti](https://github.com/getzep/graphiti) | Ap2 | 31.6k | 2026-10-10 | Py | Ideas (bi-temporal facts) |
| 4 | Memory | Zep CE | [getzep/zep](https://github.com/getzep/zep) | Ap2 | 5.0k | 2026-10-08 | — | **Deprecated** (moved to `legacy/`) |
| 4 | Memory | cognee | [topoteretes/cognee](https://github.com/topoteretes/cognee) | Ap2 | 32k | 2026-10-09 | Py | Ideas |
| 4 | Memory | LangMem | [langchain-ai/langmem](https://github.com/langchain-ai/langmem) | MIT | 1.7k | 2026-10-02 | Py | Ideas |
| 4 | Memory | Supermemory | [supermemoryai/supermemory](https://github.com/supermemoryai/supermemory) | MIT (repo); "Enterprise" self-host tier exists | 31.2k | 2026-10-11 | TS | Ideas / possible service |
| 5 | Connectors | Composio | [ComposioHQ/composio](https://github.com/ComposioHQ/composio) | MIT (SDK); platform is hosted SaaS | 30.5k | 2026-10-11 | TS/Py | Viable managed option |
| 5 | Connectors | Nango | [NangoHQ/nango](https://github.com/NangoHQ/nango) | **Elastic-2.0** | 12.6k | 2026-10-10 | TS | Amber (fine to self-host internally; no code copying) |
| 5 | Connectors | Pipedream | [PipedreamHQ/pipedream](https://github.com/PipedreamHQ/pipedream) | **Pipedream Source Available 1.0** | 11.7k | 2026-10-09 | JS | Red for code; Workday acquisition announced 2025-11-19 |
| 5 | Connectors | Arcade MCP | [ArcadeAI/arcade-mcp](https://github.com/ArcadeAI/arcade-mcp) | MIT (framework); Arcade engine closed / unknown | 1.0k | 2026-10-09 | Py | Viable managed option |
| 5 | Connectors | Paragon | — (no public OSS repo found) | Closed | — | — | — | Commercial only |
| 5 | MCP | Google Workspace MCP | [taylorwilsdon/google_workspace_mcp](https://github.com/taylorwilsdon/google_workspace_mcp) | MIT | 3.3k | 2026-10-09 | Py | Reference (OAuth 2.1 multi-user) |
| 5 | MCP | Google Calendar MCP | [nspady/google-calendar-mcp](https://github.com/nspady/google-calendar-mcp) | MIT | 1.2k | 2026-10-09 | TS | Reference / copyable |
| 5 | MCP | Gmail MCP | [GongRzhe/Gmail-MCP-Server](https://github.com/GongRzhe/Gmail-MCP-Server) | MIT | 1.2k | 2025-08 | JS | **Archived** |
| 6 | Sandbox | E2B | [e2b-dev/E2B](https://github.com/e2b-dev/E2B) + [e2b-dev/runtime](https://github.com/e2b-dev/runtime) | Ap2 | 14.3k / 1.7k | 2026-10-11 | Py/TS/Go | **Pick** (managed) |
| 6 | Sandbox | Vercel Sandbox | [vercel/sandbox](https://github.com/vercel/sandbox) | Ap2 (SDK); service is closed | 0.2k | 2026-10-09 | TS | Alternative |
| 6 | Sandbox | microsandbox | [superradcompany/microsandbox](https://github.com/superradcompany/microsandbox) | Ap2 | 8.6k | 2026-10-11 | Rust | Self-host option later |
| 6 | Sandbox | Firecracker | [firecracker-microvm/firecracker](https://github.com/firecracker-microvm/firecracker) | Ap2 | 37.3k | 2026-10-09 | Rust | Primitive (too low-level for beta) |
| 6 | Sandbox | gVisor | [google/gvisor](https://github.com/google/gvisor) | Ap2 | 19.6k | 2026-10-10 | Go | Container hardening (`runsc`) |
| 6 | Sandbox | Modal | [modal-labs/modal-client](https://github.com/modal-labs/modal-client) | Ap2 (client); platform closed | 0.5k | 2026-10-09 | Py | Alternative (Python-first) |
| 6 | Sandbox | Daytona | [daytonaio/daytona](https://github.com/daytonaio/daytona) | **AGPL-3.0** (at v0.190.0) | 71.6k | 2026-07-24 | — | **Archived**; core went private June 2026 |
| 7 | Reference | OpenPoke | [shlokkhemani/openpoke](https://github.com/shlokkhemani/openpoke) | MIT | 0.5k | 2025-09-22 | Py/TS | Ideas (stale) |
| 7 | Reference | open-poke (Composio) | [composio-community/open-poke](https://github.com/composio-community/open-poke) | **No licence** (all rights reserved) | 55 | 2026-07-26 | — | Red |
| 7 | Reference | Khoj | [khoj-ai/khoj](https://github.com/khoj-ai/khoj) | **AGPL-3.0** | 37.6k | 2026-08-02 | Py | Red (ideas only) |
| 7 | Reference | Leon | [leon-ai/leon](https://github.com/leon-ai/leon) | MIT | 17.6k | 2026-10-11 | TS | Minor reference |
| 7 | Reference | OpenHands | [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands) | MIT | 90.5k | 2026-10-11 | TS | Sandbox/runtime ideas only |
| 7 | Reference | whatsapp-claude-agent | [dsebastien/whatsapp-claude-agent](https://github.com/dsebastien/whatsapp-claude-agent) | MIT | 40 | 2026-02-09 | TS | Tiny reference |
| 7 | SaaS starter | next-forge | [vercel/next-forge](https://github.com/vercel/next-forge) | MIT | 7.7k | 2026-05-28 | TS | **Pick** (if monorepo) |
| 7 | SaaS starter | Next.js SaaS Starter | [nextjs/saas-starter](https://github.com/nextjs/saas-starter) | MIT | 16.2k | 2025-12-11 | TS | **Pick** (if minimal) |
| 7 | SaaS starter | ixartz SaaS-Boilerplate | [ixartz/SaaS-Boilerplate](https://github.com/ixartz/SaaS-Boilerplate) | MIT | 7.5k | 2026-10-01 | TS | Alternative |
| 7 | SaaS starter | BoxyHQ SaaS Starter Kit | [boxyhq/saas-starter-kit](https://github.com/boxyhq/saas-starter-kit) | Ap2 | 4.9k | 2026-07-20 | TS | Alternative (enterprise SSO/audit) |
| 7 | SaaS starter | nextjs-subscription-payments | [vercel/nextjs-subscription-payments](https://github.com/vercel/nextjs-subscription-payments) | MIT | 7.7k | 2025-01 | TS | **Archived** |

---

## 2. Per-category detail

### 2.1 WhatsApp

**Baileys** ([WhiskeySockets/Baileys](https://github.com/WhiskeySockets/Baileys))

| Item | Detail |
|---|---|
| Licence and status | MIT. Latest release v7.0.0-rc14 (2026-07-29); pushed today. Very active. |
| How it works | WebSocket implementation of the WhatsApp Web multi-device protocol. No browser, so low RAM per session. |
| Reuse (code) | All of it, as a dependency. Linked-device QR or pairing-code login, message/media receive, group metadata, sending. Auth state can be persisted to your own DB through a custom `AuthenticationState`. |
| Ban risk | The README disclaimer disowns ToS violations and says: "We discourage any stalkerware, bulk or automated messaging usage." It has no official standing with Meta. |
| Other risks | v7 is still a release candidate, so breaking changes are likely. Protocol changes from WhatsApp can break it without warning. The prior team already used it. |

**whatsmeow** ([tulir/whatsmeow](https://github.com/tulir/whatsmeow))

| Item | Detail |
|---|---|
| Licence and status | **MPL-2.0**. Pushed 2026-10-07. No GitHub releases; consumed as a Go module. |
| Track record | The most battle-tested multi-device implementation. It powers the mautrix-whatsapp Matrix bridge. |
| Reuse | As a Go sidecar ("WA gateway" microservice) if Baileys proves unstable. |
| Licence note | MPL is file-level copyleft. Using it as an unmodified library is fine in a closed product. Modified MPL files must be published. |

**whatsapp-web.js** ([wwebjs/whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js))
- Apache-2.0, 22.7k stars, last release v1.34.7 (2026-04-24).
- Drives a real WhatsApp Web inside Puppeteer/Chromium. It runs one headless Chromium per session (RAM not measured), so hundreds of linked accounts become expensive.
- Same ToS risk as Baileys. Not recommended for multi-tenant.

**WAHA** ([devlikeapro/waha](https://github.com/devlikeapro/waha))
- Apache-2.0 core, release 2026.9.2.
- Provides a REST/webhook wrapper over three engines: WEBJS, NOWEB (Baileys) and GOWS (whatsmeow).
- Multiple sessions per container needs the closed **WAHA Plus** edition, which is a cost and lock-in issue for multi-tenant.
- Useful as a design reference for session lifecycle and webhook event shapes.

**Evolution API** ([evolution-foundation/evolution-api](https://github.com/evolution-foundation/evolution-api))
- Licence is **custom**: Apache-2.0 plus extra conditions. Closed products must show a visible "uses Evolution API" notice, and frontend logos cannot be removed; otherwise a commercial licence is required.
- Last release 2.3.7 (2025-12-05); last push 2026-07-14, so cadence has slowed.
- Treat as amber. Read for ideas (multi-instance management, Chatwoot integration). Do not copy code.

**GOWA** ([aldinokemal/go-whatsapp-web-multidevice](https://github.com/aldinokemal/go-whatsapp-web-multidevice))
- MIT, built on whatsmeow, offers REST plus multi-account plus MCP.
- A good permissive reference if Rift goes the Go-sidecar route.

**Official Cloud API.** Meta's Node SDK is **archived** (2023). A plain `fetch` client is all Rift would need. The real blocker is policy (§0), not code.

**Others**
- wppconnect: **LGPL-3.0**, browser-based.
- open-wa: **Hippocratic licence**, which is not OSI-approved and is incompatible with a closed SaaS without review. It also has paid licence-key features.

**Recommendation: Baileys** (MIT), behind a `ChannelAdapter` interface. Build the WA gateway as its own process, one Baileys socket per linked account, with auth state stored encrypted in Postgres. Keep whatsmeow (Go sidecar) as the fallback. Read OpenClaw's `extensions/whatsapp` (MIT, uses Baileys) for production patterns such as reconnects, pairing and media.

### 2.2 Agent runtimes and harnesses

**What OpenClaw is now** ([openclaw/openclaw](https://github.com/openclaw/openclaw))
- MIT, about 392k stars, release v2026.10.1 (2026-10-10).
- History: it launched as "Clawdbot" in November 2025. It was renamed "Moltbot" on 2026-01-27 after an Anthropic trademark notice, then "OpenClaw" on 2026-01-30.
- It is now stewarded by the OpenClaw Foundation, a 501(c)(3). Founder Peter Steinberger joined OpenAI in February 2026; OpenAI did not acquire the project. These history points come from secondary sources.
- Architecture: a local "Gateway" control plane, more than 20 channels, and swappable models and agent harnesses as plugins.
- Its WhatsApp channel (`extensions/whatsapp`) depends on Baileys. pi's README cites OpenClaw as "a real-world integration" of the pi harness.
- Its design is single-user / self-hosted ("State, memory, and credentials live on your hardware"). The README warns that "Tools run on the host for the main session unless you configure sandboxing."
- **Reuse:** MIT, so copying is allowed. The WhatsApp extension, channel abstraction, pairing flow and skills format are useful. It is not a multi-tenant SaaS core, which matches the prior team's experience.

**Claude Agent SDK, TypeScript** ([anthropics/claude-agent-sdk-typescript](https://github.com/anthropics/claude-agent-sdk-typescript))

*Licence and status*
- **Not open source.** LICENSE.md reads: "© Anthropic PBC. All rights reserved. Use is subject to Anthropic's Commercial Terms of Service."
- Fine to use as an npm dependency in a commercial product. No code to copy.
- Very active: v0.3.296 on 2026-10-09.

*Latency (the prior team's complaint)*
- The changelog shows the unstable v2 session API was **removed**.
- The supported pattern is `query()` with an `AsyncIterable<SDKUserMessage>` for persistent multi-turn sessions, or `options.resume`.
- Pre-warming: `startup()`/`WarmQuery` is public ("first query ~20x faster"), and `prewarm()`/`SpareProcess.claim()` is alpha.
- That supports a persistent worker holding a warm session per active user, which addresses the 3–25 s per-message restarts.

*Caveats*
- It spawns a Claude Code CLI **subprocess per session**. Memory scales with concurrently-warm tenants, so idle sessions need eviction.
- It is a coding-agent harness with built-in shell and filesystem tools. Disable them or allowlist only Rift's tools.
- It is Claude-centric. The changelog mentions Bedrock, Vertex, Foundry and "gateway providers", and an `allowedProviders` setting whose exact semantics I did not verify. Whether it can drive an OpenRouter cheap model for onboarding is **unknown / unverified**, so plan a separate path for the onboarding model.

**Vercel AI SDK** ([vercel/ai](https://github.com/vercel/ai))
- Apache-2.0, 27k stars, last release 2026-10-09.
- Provides a unified provider layer (Anthropic, OpenAI and others; OpenRouter via `@openrouter/ai-sdk-provider`, Apache-2.0, v3.1.0, npm modified 2026-09-19), tool calling, a multi-step agent loop and streaming. It runs **in-process**: no subprocess and no cold start.
- **Reuse:** the swappable model layer, and the Next.js portal's chat/stream UI.
- Risk: it is fast-moving, and major versions have breaking changes.

**pi** ([earendil-works/pi](https://github.com/earendil-works/pi))
- MIT, about 114k stars, v1.1.0 (2026-10-07).
- "Minimal, extensible agent harness" with a unified LLM API, agent loop, SDK and RPC modes. Packages: `agent`, `ai`, `mcp`, `durable`, `server`, among others.
- OpenClaw embeds it.
- **Reuse:** a copyable minimal agent loop plus multi-provider client. A credible alternative to writing the loop on the AI SDK.
- Risk: the repo auto-closes PRs and issues from new contributors, and it is coding-agent-oriented by default.

**Mastra** ([mastra-ai/mastra](https://github.com/mastra-ai/mastra))
- Apache-2.0 except `ee/` directories, which are under a commercial licence. Avoid importing `ee` packages (auth, agent-builder, editor).
- @mastra/core 1.75.0 (2026-10-07).
- Batteries included: agents, workflows, memory, evals. Built on the AI SDK.
- Good if the team wants a framework. Heavier than "persistent worker plus thin loop".

**Other runtimes**
- **LangGraph.js** (MIT): graph/state-machine orchestration with checkpointing. Capable, but more abstraction than Rift needs.
- **OpenAI Agents SDK, JS** (MIT): lightweight and multi-agent, but tuned to OpenAI.
- **Letta** (Apache-2.0): the V1 server was retired to an `archive` branch. Active work moved to [letta-ai/letta-code](https://github.com/letta-ai/letta-code). Its memory-block concept (core / archival) is worth borrowing. Do not depend on the old server.
- **Inngest AgentKit** (Apache-2.0): last release 2025-11, last push 2026-04. Low activity; skip.
- **nanobot** (MIT, Python) and **Hermes Agent** (MIT, Python, about 253k stars, v0.21.6):
  - Both are self-hosted personal agents with chat gateways (Hermes includes WhatsApp), cron-style scheduled tasks, voice-memo transcription and persistent memory.
  - Hermes adds agent-curated memory with "nudges", FTS5 session search and pluggable sandbox backends (Docker, Modal, Daytona, Vercel Sandbox).
  - Both are single-user; the ideas are what transfer.

**Recommendation.** Run a persistent TypeScript worker that owns sessions and tools:
- **Vercel AI SDK** is the model and tool layer. It gives one interface for Claude and the OpenRouter onboarding model.
- The Rift-owned agent loop can be about 300 LOC, or **pi**'s `agent`/`ai` packages if you prefer not to write it.
- Use the **Claude Agent SDK** only if the team specifically wants Claude Code's built-in context management or compaction. If so, use streaming-input `query()` plus `startup()` warm-up, with built-in tools disabled.

### 2.3 Durable execution and scheduling

**What Rift needs**
- Per-user cron in the user's time zone (morning brief, weekly digest).
- One-off delayed jobs (15 minutes before each calendar event, rescheduled when the event moves).
- Retries and idempotency on outbound sends.
- Approval queues that pause until a human approves.

**Options**
- **pg-boss** (MIT, 12.37.1, 2026-10-08): Postgres-native. README lists "Cron and RRULE scheduling, job deferral". Per-schedule time-zone support was not verified in this pass. Also offers delayed jobs, singleton keys for deduplication, and retries. No extra infrastructure. **Best fit for tens to hundreds of users.**
- **DBOS Transact TS** (MIT, v5.2): durable workflows checkpointed in Postgres, plus scheduled workflows (scheduling not verified in this pass). Use it when a routine is multi-step (fetch → summarise → await approval → send) and must resume exactly where it stopped after a crash. Library only; no server.
- **Graphile Worker** (MIT): fast Postgres queue with crontab support. Equivalent to pg-boss.
- **Temporal** (MIT server and SDK): the gold standard for durability, but you operate a cluster or pay for Temporal Cloud. Overkill for a closed beta.
- **Trigger.dev** (Apache-2.0, v4.7.3): managed or self-host. Good DX for AI tasks; self-hosting runs several services.
- **Hatchet** (MIT, Go): Postgres-backed orchestration with durable tasks. A viable middle ground.
- **BullMQ** (MIT): mature, but adds Redis. Its repeatable jobs work fine.
- **Inngest:**
  - The server is **SSPL-1.0** with a delayed Apache "future licence". Do not fork or copy it. Using Inngest Cloud from a closed product is fine.
  - The JS SDK's `package.json` declares Apache-2.0. GitHub's repo-level detection for `inngest/inngest-js` shows GPL-3.0, which I did not resolve, so verify before vendoring.
- **Restate:**
  - The server is **BSL-1.1**. You may self-host it, but not offer it as a public Restate platform service.
  - The TS SDK is MIT. Acceptable to run; do not copy server code.

**Recommendation.** Start with **pg-boss** on the same Postgres. Store routines as rows; the scheduler materialises the next run, and calendar-change webhooks reschedule pre-meeting jobs. Add **DBOS** for the approve-then-send and multi-step flows if pg-boss handlers get complicated. Revisit Temporal or Trigger.dev only beyond about 1k users.

### 2.4 Memory

**Options**
- **mem0** (Apache-2.0, 67k stars, ts-v3.3.1):
  - Extracts facts from conversations with ADD/UPDATE/DELETE semantics. Supports many vector stores, including pgvector, with an optional graph store.
  - **Reuse:** extraction and conflict-resolution prompts, and the memory schema ideas. The TS SDK can be used directly, but provenance and "visible/correctable" UX are on you.
- **Graphiti** (Apache-2.0, 31.6k stars):
  - Bi-temporal knowledge graph: facts have valid-from and valid-to dates and episodes as provenance. Needs Neo4j or FalkorDB, and it is Python.
  - Its **episode → fact provenance** and **fact invalidation** model maps well to "visible, correctable memory with provenance".
- **Zep CE:** **deprecated** (moved to `legacy/`, unsupported). Zep is now a hosted product on Graphiti.
- **cognee** (Apache-2.0, v1.6.3): graph plus vector memory pipelines in Python. Ideas only.
- **LangMem** (MIT, no releases): LangGraph-tied memory tools (semantic, episodic, procedural). Ideas only.
- **Supermemory** (MIT repo, server-v0.0.8):
  - Memory engine with a self-host mode and user profiles. The docs mention a separate "local vs Enterprise" self-host split.
  - Young (0.0.x server). Watch it.
- **Letta memory blocks:** the "core memory" pattern (small, always-in-context, user-editable blocks) is a good UX model for Rift's portal.

**Recommendation: build it on Postgres + pgvector** (PostgreSQL licence, permissive). Proposed schema:
- `memories(id, tenant_id, subject, fact, kind, confidence, source_type, source_ref, created_at, valid_from, valid_to, superseded_by, user_edited)`
- an embedding column
- row-level security per tenant

Borrow from the others:
- mem0's extraction and update prompts
- Graphiti's temporal invalidation
- Letta's always-in-context "profile" block

This gives exact provenance (which WhatsApp message, email or calendar event a fact came from) and a correctable UI, which off-the-shelf libraries do poorly.

### 2.5 Connectors and auth

**Options**
- **Composio** (MIT SDK, 30.5k stars):
  - Hosted platform with managed OAuth, Gmail/Calendar toolkits and multiple connected accounts per user.
  - Fastest path, but tokens live with a vendor. The platform itself is closed SaaS.
  - OpenPoke uses it for Gmail.
- **Nango** (**Elastic-2.0**):
  - You may self-host it for Rift's own use. You may not offer Nango itself as a hosted service, and you may not bypass licence keys.
  - Strong OAuth token management and sync engine.
  - Do not copy its code into Rift. Running it as a service is fine.
- **Pipedream / Pipedream Connect:**
  - The repo is under the **Pipedream Source Available License 1.0**, which excludes "any commercial use" that competes. **Red for code reuse.**
  - Workday announced a definitive agreement to acquire Pipedream on 2025-11-19, expected to close by 2026-01-31. I did not confirm the close. Expect roadmap and pricing to shift toward Workday.
  - The prior team's dependency is a strategic risk.
- **Arcade:** [arcade-mcp](https://github.com/ArcadeAI/arcade-mcp) (MIT) is the tool/MCP framework. The Arcade engine and auth service are commercial; their licence is closed / unknown.
- **Paragon:** commercial embedded-iPaaS. I found no OSS repo; closed.

**MCP servers for Gmail/Calendar**
- [taylorwilsdon/google_workspace_mcp](https://github.com/taylorwilsdon/google_workspace_mcp) (MIT): OAuth 2.1 multi-user, stateless container mode, 120+ tools. A good reference for scoping and token flow.
- [nspady/google-calendar-mcp](https://github.com/nspady/google-calendar-mcp) (MIT, TS): multi-account calendar tools. Copyable.
- [GongRzhe/Gmail-MCP-Server](https://github.com/GongRzhe/Gmail-MCP-Server): **archived**.

**Recommendation.** Rift needs only Google at launch, so **own the Google OAuth directly**:
- Use `googleapis` with `access_type=offline`, and store refresh tokens encrypted per (user, account).
- Use Gmail push via Pub/Sub `watch` and Calendar push via `events.watch` channels.
- Expose Rift's own typed tools, and copy patterns from the two MIT MCP servers above.
- This avoids a token-custody vendor and Pipedream's uncertainty.

Use **Composio** only if the connector list grows past Google quickly.

Note that Gmail restricted scopes (read/modify) require Google's OAuth verification and a CASA security assessment (recurrence not verified in this pass). That cost is the same whichever vendor you use, unless the vendor's verified app is used.

### 2.6 Sandboxing for agent tools

**Options**
- **E2B** (Apache-2.0 SDK; runtime/infra in [e2b-dev/runtime](https://github.com/e2b-dev/runtime), Apache-2.0):
  - MicroVM sandboxes (Firecracker basis not verified in this pass). Managed cloud, or self-hostable since the runtime is open.
  - Strong TS SDK and pause/resume. Very active.
- **Vercel Sandbox** (Apache-2.0 SDK; service closed): ephemeral microVM compute (underlying tech not verified in this pass). A natural fit if the portal is already on Vercel.
- **microsandbox** (Apache-2.0, v0.7.8): local-first libkrun microVMs. Promising for self-hosting later; pre-1.0.
- **Firecracker** (Apache-2.0): the underlying primitive. Building orchestration yourself is not beta-appropriate.
- **gVisor** (Apache-2.0): a user-space kernel (`runsc`) that hardens ordinary containers. A cheap upgrade if per-tenant containers stay.
- **Modal** (Apache-2.0 client; platform closed): sandboxes with good Python ergonomics.
- **Daytona:**
  - The OSS repo is **archived**. Its README says core development moved to a private codebase in June 2026.
  - The last OSS licence (v0.190.0) is **AGPL-3.0**.
  - Do not build on it.

**Recommendation.** Most of Rift's tools (Gmail, Calendar, memory, send) are *trusted, typed API calls* and do not need a sandbox. Run them in-process with per-tenant credential scoping and Postgres row-level security. Use **E2B** only for genuinely untrusted execution (code/shell, file parsing of user uploads if you are paranoid), with one sandbox per tenant-task. Use gVisor if you keep per-tenant containers.

### 2.7 Reference products and SaaS starters

**Personal assistants**
- **OpenPoke** (MIT):
  - Mirrors Poke's split between the interaction agent and execution agents, plus Gmail via Composio, a trigger scheduler and "important email" watchers, and a Next.js UI.
  - **Stale** (last push 2025-09-22). Small and readable; worth reading for the agent split and triggers.
- **composio-community/open-poke:** **no licence**, so all rights reserved. Read only.
- **Hermes Agent** (MIT), the best idea source for "proactive personal agent":
  - cron with delivery to any chat platform
  - curated memory with periodic nudges
  - FTS5 session search
  - voice memo transcription
  - pluggable sandbox backends
- **nanobot** (MIT): small core, "Dream" long-term memory, scheduled automation. Readable.
- **OpenClaw** (MIT): see §2.2.
- **Khoj** (**AGPL-3.0**): scheduled automations and a second-brain design. **Do not copy code**, since AGPL network-use obligations would apply to Rift.
- **Leon** (MIT): an older personal assistant architecture. Low relevance.
- **OpenHands** (MIT): a coding agent. Only its sandbox/runtime separation is relevant.
- **dsebastien/whatsapp-claude-agent** (MIT): a tiny WhatsApp ↔ Claude Code bridge. A trivial reference.

**SaaS starters**
- **next-forge** (MIT, v6.0.2, 2026-03): Turborepo with auth, billing, DB, email, analytics and observability packages. Good if Rift wants a monorepo (portal + worker + WA gateway).
- **nextjs/saas-starter** (MIT, last push 2025-12): minimal Next.js + Postgres + Stripe + shadcn. Easiest to understand.
- **ixartz/SaaS-Boilerplate** (MIT): multi-tenancy, i18n and testing set up.
- **BoxyHQ saas-starter-kit** (Apache-2.0): team/tenant management, SSO and audit logs.
- **vercel/nextjs-subscription-payments:** **archived**.

**Recommendation.** Start from **next-forge** if the team wants the portal, worker and gateway in one monorepo; otherwise **nextjs/saas-starter**. Billing is likely unnecessary for a closed beta, so keep auth, DB and usage metering.

---

## 3. Recommended stack

| Layer | Choice | Licence | Why |
|---|---|---|---|
| Channel | **Baileys** WA gateway process behind a `ChannelAdapter`; whatsmeow as fallback; one more non-WhatsApp channel (e.g. Telegram or web chat) from day one | MIT / MPL-2.0 | Only path for a general-purpose assistant on WhatsApp in IN/SG, given Meta §4.7. Lowest RAM per session. The adapter boundary limits policy and ban blast radius. |
| Agent worker | Persistent Node worker per shard; **Vercel AI SDK** for models and tools; thin Rift-owned loop (or **pi**) | Apache-2.0 / MIT | Warm in-process sessions with no subprocess per message, which removes the OpenClaw latency. One API for Claude and the OpenRouter onboarding model. |
| Optional Claude harness | **Claude Agent SDK** with streaming-input `query()` + `startup()`, built-in tools off | Proprietary (Commercial ToS) | Only if its context management is wanted. Budget memory for one subprocess per warm session. |
| Scheduling / durability | **pg-boss** (+ **DBOS** for approve-then-send workflows) | MIT | Postgres-only. Time-zone cron, delayed jobs, deduplication and durable steps without new infrastructure. |
| Memory | **Postgres + pgvector**, custom schema with provenance and temporal validity; borrow mem0 prompts and Graphiti's invalidation model | PostgreSQL / Apache-2.0 ideas | Exact provenance and user correction are product requirements; libraries do not give them cleanly. |
| Connectors | **Direct Google OAuth** (`googleapis`), multi-account, push notifications; copy patterns from MIT MCP servers; Composio as an escape hatch | Apache-2.0 / MIT | No token-custody vendor. Pipedream is source-available and changing hands. |
| Media | Voice: Whisper-class STT API; images/PDF: Claude vision / PDF input via the AI SDK | n/a | Out of OSS scope; keep behind the model layer. |
| Sandbox | In-process typed tools + Postgres RLS; **E2B** for any untrusted code; gVisor if per-tenant containers stay | Apache-2.0 | Most tools are API calls, so sandbox only what is actually untrusted. |
| Portal | **next-forge** or **nextjs/saas-starter** | MIT | Auth, DB and UI scaffolding; add connections, memory, routines and usage pages. |

**Why this beats the prior OpenClaw design.**
- OpenClaw and Hermes are single-user gateways. Rift needs a multi-tenant control plane.
- Owning one persistent worker that holds warm sessions *and* tools removes the per-message session restart.
- Postgres as the single system of record (jobs, memory, tokens, approvals, usage) keeps beta operations simple.

---

## 4. Licence red list (do not copy code into closed Rift)

| Project | Licence | Restriction | Allowed use |
|---|---|---|---|
| Khoj | AGPL-3.0 | Network copyleft: a SaaS using modified code must release its source | Ideas only |
| Daytona (OSS, archived) | AGPL-3.0 | Same as above; repo also archived | Avoid entirely |
| Inngest server | SSPL-1.0 (+ delayed Apache) | Offering as a service triggers whole-stack source disclosure | Use Inngest Cloud as a vendor; no forking |
| Restate server | BSL-1.1 | No public Restate platform service; not OSI-approved | Self-host is OK; do not copy server code |
| Nango | Elastic-2.0 | Cannot offer as a hosted service or bypass licence keys | Self-host as an internal service; no code copying |
| Pipedream | Pipedream Source Available 1.0 | Excludes commercial use that competes; acquisition by Workday announced | Use the hosted API only, with care |
| open-wa | Hippocratic (H-DNH 1.1) | Ethical-use clauses; not OSI-approved; paid licence key | Avoid |
| composio-community/open-poke | No licence | All rights reserved | Read only |
| Claude Agent SDK (TS) | Proprietary, "All rights reserved" | Anthropic Commercial ToS | Dependency only |
| WAHA Plus | Commercial | Paid edition for multi-session | Core is Apache-2.0 |
| Mastra `ee/` | Commercial (`ee/LICENSE`) | Enterprise directories only | Rest is Apache-2.0 |

**Amber (usable with care)**
- **whatsmeow, MPL-2.0:** publish any modified files.
- **wppconnect, LGPL-3.0:** dynamic-link use only; publish modifications to the library.
- **Evolution API, Apache-2.0 + extra conditions:** a visible "uses Evolution API" notice is required in closed systems.
- **inngest-js:** package.json says Apache-2.0, but GitHub detects GPL-3.0 at repo level. Verify before vendoring.

**Policy red flag (not a licence, but critical):** Meta's WhatsApp Business Platform §4.7 bans general-purpose AI assistants on the official API outside the listed markets. Unofficial libraries breach WhatsApp's ToS. See §0.

---

## 5. Sources (all accessed 2026-10-11)

**GitHub data**
- GitHub REST API (`gh api repos/...`, `/license`, `/releases/latest`, `/readme`) for every repo linked above.
- Daytona AGPL licence at tag v0.190.0: https://github.com/daytonaio/daytona/blob/v0.190.0/LICENSE
- Claude Agent SDK TS CHANGELOG: https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md

**Meta / WhatsApp policy**
- Meta Terms for WhatsApp Business Platform §4.7 (last modified 2026-09-23): https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform
- Meta, "AI Providers" pricing/markets (updated 2026-05-12): https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers
- respond.io, WhatsApp general-purpose chatbot ban (vendor source): https://respond.io/blog/whatsapp-general-purpose-chatbots-ban
- Business Standard, Meta bans AI chatbots from WhatsApp Business API: https://www.business-standard.com/technology/tech-news/meta-bans-ai-chatbots-from-whatsapp-business-api-chatgpt-to-shut-down-jan-2026-125102200335_1.html
- TechCrunch, Brazil orders Meta to suspend the policy (2026-01-13): https://techcrunch.com/2026/01/13/brazil-orders-meta-to-suspend-policy-banning-third-party-ai-chatbots-from-whatsapp
- TechCrunch, WhatsApp excludes Brazil (2026-01-15): https://techcrunch.com/2026/01/15/after-italy-whatsapp-excludes-brazil-from-rival-chatbot-ban
- Storyboard18, EU 12-month allowance: https://storyboard18.com/brand-makers/meta-to-allow-rival-ai-chatbots-on-whatsapp-in-europe-for-12-months-amid-eu-probe-2-91405.htm

**Ban-risk reports (vendor sources, unverified figures)**
- Achiya Automation: https://achiya-automation.com/en/blog/whatsapp-spam-detection-2026/
- Zylos: https://zylos.ai/research/2026-01-26-whatsapp-api-automation
- ChatDaddy: https://help.chatdaddy.tech/article/ban-type-distribution

**Pipedream acquisition**
- Workday press release (2025-11-19): https://newsroom.workday.com/2025-11-19-Workday-Signs-Definitive-Agreement-to-Acquire-Pipedream

**OpenClaw history**
- Wikipedia: https://en.wikipedia.org/wiki/OpenClaw
- Morph (secondary source): https://www.morphllm.com/clawdbot

**Unknown / unverified**
- Whether Workday's Pipedream acquisition has closed.
- Whether Meta's EU/Brazil AI-provider allowances persist after 2026-05-13.
- The Claude Agent SDK's support for non-Anthropic (OpenRouter) models.
- The repo-level GPL detection on inngest-js.
- The Arcade engine and Paragon licences (closed).

---

## Addendum (2026-10-11): per-user agent hosting platforms

Added after the decision to run each user's agent on their own Claude Code / Codex sign-in ([ADR-0016](../adr/0016-agent-box-runtime.md)). These are managed services, not code to copy.

| Platform | Model | BYO Claude/Codex plan | Idle behaviour | Notes |
|---|---|---|---|---|
| [Maritime](https://maritime.sh/docs/how-it-works) | One Firecracker micro-VM per agent/end user, persistent `/data` | Codex: `codex login --device-auth`, stored on `/data`; Claude Code template uses an API key | Snapshot sleep, wake ~1.1–1.4 s; timers don't fire while asleep (`GET /schedules`) | Flat ~$1/machine/month; SDK `provision({externalId})`, per-user spend caps, delegated `eu_` tokens; 30 s reply budget |
| [Cantelop](https://cantelop.com/guides/claude-code) | Ephemeral Firecracker sandbox per Session, durable per-user Workspace (NFS) | Built for it: unmodified Claude Code via `claude auth login`, credentials in `/workspace/.claude`, never read by the app; Codex supported | Sandbox released after work; warm pool ~250 ms; `keepAliveSeconds` | Young (first release 2026-09-03); MCP tools per session; queue/steer/cancel; interrupted turns not replayed |
| [E2B](https://github.com/e2b-dev/E2B) | Sandboxes with pause/resume, volumes | Possible (run unmodified CLI yourself) | Pause/resume | Apache-2.0, self-hostable; volumes not safely multi-writer |
| Self-hosted Firecracker | Our own jailer + control plane | Possible | Our design | Runs on EC2 nested virtualization (C8i/M8i/R8i, all commercial regions, since 2026-02) — [AWS docs](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html) |
