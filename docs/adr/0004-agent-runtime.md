# ADR-0004: Own a thin agent harness in a stateless worker; no OpenClaw, no per-tenant containers

- **Status:** Proposed — **amended by [ADR-0016](0016-agent-box-runtime.md)**: the in-process harness runs Rift-key roles (onboarding, fast tasks, fallback); connected users' main agent runs in a per-user box; "no per-tenant containers" now applies to the control plane only
- **Date:** 2026-10-11
- **Deciders:** Harshith
- **Notion record:** to be logged; resolves the open "Persistent Worker vs OpenClaw" analysis (Aug 2026) and RIFT-24 (session persistence)
- **Related:** ADR-0005 (models), ADR-0006 (durable execution), ADR-0010 (action policy)

## Context

- The previous build ran OpenClaw per tenant. The team measured that OpenClaw restarted the agent session on every message: ~3–5 s for simple replies, ~16–25 s for email/calendar reads, and could not keep tools connected without the restart (Notion, Aug 2026). OpenClaw is a single-user runtime (MIT, now foundation-run).
- A 30 Sep code audit found the Pipedream project token readable inside tenant containers (RIFT-1).
- The Claude Agent SDK can keep a warm session via streaming input, but spawns a Claude Code CLI subprocess per session, is proprietary, ships coding tools, and requires API-key auth for products ([platform-constraints §5](../research/platform-constraints.md)).
- The lecture's architecture puts the agent loop on the server, keeps the client thin with one `send_to_user` tool, persists all state to a database, and sleeps between triggers.

## Decision drivers

1. Reply latency (target p50 < 4 s without tools).
2. Multi-tenant isolation with credentials outside the model's reach.
3. Durability across crashes and deploys.
4. Small, readable, swappable code (models change every few months).

## Options considered

| Option | Pros | Cons |
|---|---|---|
| OpenClaw per tenant | Batteries included | Per-message restart, single-user, credential exposure history |
| Claude Agent SDK warm sessions | Built-in compaction | Subprocess per session (RAM), coding-agent defaults, Claude-only, proprietary |
| Mastra / LangGraph | Framework features | More abstraction than needed; harder to control prompt order for caching |
| **Rift-owned thin loop on Vercel AI SDK, run inside DBOS workflows** | In-process, no cold start; full control of context order; any provider | We own the glue (prompt assembly, compaction, tool registry) |

## Decision

1. **Stateless worker, durable state.** The agent loop runs inside a DBOS workflow in the `worker` service. Each model call and each tool call is a DBOS step. No per-user process, container or VM stays warm. State (messages, summaries, memory, pending approvals) is loaded from Postgres per turn.
2. **Thin harness we own (`packages/agent`):**
   - Context assembly in a fixed, cache-stable order ([overview §7](../architecture/overview.md#7-agent-harness-and-context)).
   - Tool registry with zod-typed inputs/outputs; every tool declares a risk tier (read / internal-write / outward) consumed by the action policy (ADR-0010).
   - One output tool `send_to_user`; channels render it.
   - Max steps per turn (default 12) and per-turn token budget; descriptive tool errors written for the model.
   - Sub-agents as child workflows with their own small context, returning structured results only.
3. **No shell, filesystem or generic HTTP tools in v1** (browser: amended by [ADR-0018](0018-agent-browser.md) — a separate per-task browser VM driven through the toolhost). All tools are typed API calls executed in-process with credentials resolved server-side by account ID. This removes the need for per-tenant sandboxes. If untrusted code execution or computer use is ever added, it runs in a managed microVM sandbox (E2B, Apache-2.0) per task, never in the worker.
4. **Tool search deferred.** With fewer than 20 tools, all definitions stay in the cached prefix. Introduce tool search when the set grows past ~30 or definitions exceed ~8k tokens.
5. **Skills as files.** Behaviour playbooks live in `skills/*.md`, versioned and reviewed like code, loaded on demand.

We will **not** run OpenClaw, Claude Code, or any per-tenant container in the request path.

## Consequences

- Positive: no cold start; latency dominated by the model; crash-safe turns; credentials never in model context; harness small enough to rewrite when models change.
- Negative: we maintain compaction, prompt assembly and tool plumbing ourselves (bounded work, estimated in the Aug analysis as "standard app plumbing").
- Follow-ups: harness spike measuring p50/p95 latency on 50 scripted turns against the targets before M1 exit.

## Validation

- Latency SLOs in [overview §11](../architecture/overview.md#11-quality-attributes-targets-for-beta).
- Revisit if prompt-cache hit rate < 70% on steady conversations, or if a managed agent runtime offers multi-tenant isolation plus our context control.

## References

- Lecture: Lee Robinson, Stanford CS146S (2026-10-09), sections "Inside an always-on agent" and "The harness".
- Notion: Persistent Worker (Rocky Proxy) vs OpenClaw — Architecture Decision (2026-08-21).
- [oss-landscape.md §2.2](../research/oss-landscape.md)
