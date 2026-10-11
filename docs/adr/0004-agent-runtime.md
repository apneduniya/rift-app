# ADR-0004: Own a thin agent harness in a stateless worker for Rift-keyed roles; no OpenClaw

- **Status:** Accepted for now (2026-10-12) — **narrowed by [ADR-0016](0016-agent-box-runtime.md)** (2026-10-11). This ADR now governs only the in-process harness for **Rift-keyed roles**: onboarding chat before a plan is connected, the `fast` role (routing, memory extraction, auto-review, notification gate), fallback when a user's plan is unavailable, and group replies for non-users. A connected user's **main agent runs in their box** (ADR-0016). Everything either path can do goes through the **same toolhost tools** (ADR-0016 §1): native Rift tools, Google, Composio app connectors (ADR-0019), the browser (ADR-0018) and vault fills (ADR-0017).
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
   - Tool registry with zod-typed inputs/outputs; every tool declares a policy descriptor (capability, effect, scope, taint, undo; ADR-0010 §0) consumed by the action policy.
   - One output tool `send_to_user`; channels render it.
   - Max steps per turn (default 12) and per-turn token budget; descriptive tool errors written for the model.
   - Sub-agents as child workflows with their own small context, returning structured results only.
3. **One tool surface for both paths.** The in-process harness calls the same toolhost tool registry the boxes reach over MCP (ADR-0016 §1), so a tool, its policy class (ADR-0010) and its credentials are defined once. No shell or generic HTTP tools; the browser is a separate per-task VM (ADR-0018); app connectors run through Composio inside the toolhost (ADR-0019); credentials are resolved server-side by account id and never enter model context.
4. **Tool search when the set grows.** Native tools stay in the cached prefix. Composio app tools are exposed only for apps the user has connected, and through tool search (Composio's own search or ours) once the set passes ~30 tools or ~8k tokens of definitions.
5. **Skills as files.** Behaviour playbooks live in `skills/*.md`, versioned and reviewed like code, loaded on demand.

We will **not** run OpenClaw. Claude Code / Codex run only inside per-user boxes (ADR-0016), never inside the control plane's worker.

## Consequences

- Positive: no cold start for Rift-keyed roles; crash-safe turns; credentials never in model context; harness small enough to rewrite when models change; one tool registry shared with boxes.
- Negative: we maintain compaction, prompt assembly and tool plumbing ourselves (bounded work, estimated in the Aug analysis as "standard app plumbing").
- Follow-ups: harness spike measuring p50/p95 latency on 50 scripted turns against the targets before M1 exit.

## Validation

- Latency SLOs in [overview §11](../architecture/overview.md#11-quality-attributes-targets-for-beta).
- Revisit if prompt-cache hit rate < 70% on steady conversations, or if a managed agent runtime offers multi-tenant isolation plus our context control.

## References

- Lecture: Lee Robinson, Stanford CS146S (2026-10-09), sections "Inside an always-on agent" and "The harness".
- Notion: Persistent Worker (Rocky Proxy) vs OpenClaw — Architecture Decision (2026-08-21).
- [oss-landscape.md §2.2](../research/oss-landscape.md)
