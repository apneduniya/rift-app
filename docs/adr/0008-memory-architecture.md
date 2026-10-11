# ADR-0008: Build layered, sourced, bi-temporal memory on Postgres instead of adopting a memory framework

- **Status:** Proposed
- **Date:** 2026-10-11
- **Deciders:** Harshith (technical), Shaurya (product behaviour, DEC-18)
- **Notion record:** implements DEC-18 (memory built in, visible, correctable)
- **Related:** ADR-0007; stories 10–11; Memory migration research (Notion, 4 Oct)

## Context

DEC-18 requires users to see what Rift knows, where it came from and how it changed, and to correct or remove it. Imported context (ChatGPT/Claude summaries) must be reviewed fact by fact and never activate permissions. Household facts may be shared; health and work facts must not be auto-shared. Frameworks (mem0, Graphiti, Letta, Zep) each solve part of this; none gives exact provenance plus a correctable UI out of the box, and Zep CE and the Letta V1 server are deprecated ([oss-landscape §2.4](../research/oss-landscape.md)). The lecture describes the layers that work in production: core facts always in context, dated logs, short-lived scratchpad notes, and everything else searchable.

## Decision drivers

1. Every fact traceable to a source and time.
2. Correct once, applies everywhere; forget means removed from retrieval.
3. Household visibility per fact.
4. Small always-on context (cost, cache stability).

## Decision

Five layers, all in Postgres:

| Layer | What | In context | Written by |
|---|---|---|---|
| **Core profile** | ≤1.5k tokens: name, household, time zone, key preferences, standing instructions | Always (cached prefix) | Memory extractor, user edits |
| **Facts** | Atomic statements with `subject`, `kind`, `status` (inferred / confirmed / corrected / forgotten), `visibility`, `confidence`, `valid_from` / `valid_to`, `superseded_by`, `source_ref` | Retrieved per turn | Extractor sub-agent, user |
| **Episodic log** | Dated summaries of conversations and routine runs | Retrieved by date or query | Compaction workflow |
| **Workstreams** | Ongoing jobs that span days ("find a tutor for Leo"): title, objective, status (active / waiting / completed / cancelled), next step, notes, up to 8 sourced observations; saves are revision-checked to avoid lost updates | Active ones listed per turn (titles + next step) | Agent, user (pattern from OpenInstinct `shared/workstreams/schema.ts`) |
| **Scratchpad** | Ephemeral working notes for an in-flight task, TTL ≤ 24 h | Current turn only | Agent |
| **Source documents** | Messages, email bodies, event details, forwarded files (untrusted) | Retrieved by search, fenced as data | Connectors, gateway |

Rules:

- **Extraction** runs asynchronously after turns and syncs, using the `fast` model with an ADD / UPDATE / INVALIDATE / NOOP decision per candidate (adapted from mem0's approach, Apache-2.0). Contradictions invalidate the old fact (`valid_to`, `superseded_by`) rather than overwrite it (Graphiti's bi-temporal model).
- **Inferred facts** are never stated as certain; the agent says "I think…" or asks.
- **Proposed facts** (from the first-run Google read and imports) are stored with `status = proposed` and are **not used in answers** until the user confirms them; low-confidence ones start switched off (First-run brief).
- **No-guess list:** the extractor never infers health, money, religion or family-problem facts; such facts exist only if the user states them.
- **Sensitive kinds** (`health`, work/client facts) default to `private` and are never promoted to `household`.
- **Forget** sets `status = forgotten`, removes the embedding, and excludes the fact from retrieval and exports; source documents can be deleted separately.
- **Imports** create `proposed` facts with `source_type = import` that require user confirmation — as one-time "Is this right?" cards in chat (and on the first-run result screen), never through a portal memory list (none in v1, Adarsh 2026-10-12).
- **Retrieval:** hybrid (vector + full-text) over facts and episodic logs, filtered by RLS and visibility, top-k with recency boost; results are injected in the per-turn section, never the cached prefix.
- **Relationship map** (story 10) is a view over facts grouped by subject, not a graph database.

## Consequences

- Positive: exact provenance; simple correction semantics; no extra infrastructure.
- Negative: we own extraction quality; needs an eval set for extraction precision/recall and for "forget" leaks.
- Follow-ups: memory eval dataset (50 conversations, labelled facts) before M1 exit.

## References

- Lecture: context engineering and memory layers, Stanford CS146S, 2026-10-09
- [mem0](https://github.com/mem0ai/mem0) · [Graphiti](https://github.com/getzep/graphiti) · Letta memory blocks (ideas only)
- Notion: Memory migration · what actually transfers (4 Oct 2026)
