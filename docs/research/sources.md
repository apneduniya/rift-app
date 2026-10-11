# Sources and provenance

> Status: Current · 2026-10-11 · How the inputs to these docs were gathered, so claims can be traced.

## Team inputs (Rift Notion workspace, read 2026-10-11 via its public pages)

| Page / database | Used for |
|---|---|
| Rift (home) | Workspace map, roles, databases |
| Product direction · 4 October 2026 | Promise, three experiences, confirmed requirements, open decisions |
| Onboarding flow · first message to first useful result | Journey, six questions, recovery cases |
| Review the screens (12 stories) + Screen Reviews database (29 rows) | Jobs, intended behaviours, review questions |
| Agent Flow Maps + Agent Onboarding Flows database (108 rows) | Competitor onboarding evidence (9–10 Oct 2026) |
| Rift Decisions Log (DEC-1 … DEC-22) | Decisions cited as `DEC-##` |
| Rift Build Board (RIFT-1 … RIFT-48) | Tickets cited as `RIFT-##`, audit findings |
| Rift — Sprints 1–3 (broad strokes), 6 Oct 2026 | 5 Oct sync changes, sprint goals, conflicts |
| Rift Library: SOP; Memory migration; Persistent Worker vs OpenClaw (historical); v0 Prototype Spec (historical); Where everything lives | Process rules, memory import design, latency evidence, prior designs |
| Vault brief (Shaurya, Oct 2026): "Vault: logins and cards that Rift can use but cannot read" | ADR-0017, ADR-0018, PRD §6.10 |
| First-run brief (Shaurya, Oct 2026): "First run: Rift learns from Google, then proposes the first tasks" | PRD §6.1a, ADR-0008, ADR-0009 |
| "Agent Flow Maps (Copy)" PDF supplied by Harshith | Same content as the Notion page, used as a cross-check |

Restricted pages (September competitive dossier, October 1 one-pager, evidence map) were not accessed; the Notion index marks them superseded or restricted.

## Lecture

Lee Robinson, *How do always-on, proactive agents like @Bot work?*, Stanford CS146S, posted 2026-10-09 ([post](https://x.com/leerob/status/2108650243365736855)). The 45-minute video was transcribed locally with whisper.cpp (small.en) for these docs; quotes in ADRs are paraphrased from that transcript. Key ideas used: sleep/wake server and VM; thin client with a single `send_to_user` tool; durable workflows (Temporal) over job queues; priority queue with batching; tool search; cheapest-first resolution ladder; sub-agents as durable workflows; prompt-cache discipline (fixed order, hashed sections, pre-warm, compaction inside the cache window); layered memory; auto-review and prompt-injection defence; eval flywheel; "delete the product".

## Research runs (2026-10-11)

Parallel research agents opened primary sources (vendor pages, docs, terms, statutes, GitHub API). Each claim in the research files is tagged with its source type. Outputs: [competitors.md](competitors.md), [platform-constraints.md](platform-constraints.md), [oss-landscape.md](oss-landscape.md). Additional checks done directly: DBOS scheduling docs, pg-boss scheduling docs, next-forge's Next.js version, repo licences for DBOS, pg-boss, Better Auth, Drizzle, Baileys.

## Confidentiality

These docs deliberately omit phone numbers, account ids, email addresses, meeting links and real pilot names that appear in the Notion sources. Personas in the PRD are fictional.
