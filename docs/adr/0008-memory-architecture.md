# ADR-0008: Build layered, sourced, bi-temporal memory on Postgres instead of adopting a memory framework

- **Status:** Accepted (Adarsh, 2026-10-12) — revised with the memory design ([memory-design.md](../research/memory-design.md), [memory-research.md](../research/memory-research.md))
- **Date:** 2026-10-11 · revised 2026-10-12
- **Deciders:** Adarsh (technical), Shaurya (product behaviour, DEC-18)
- **Notion record:** implements DEC-18 (memory built in, visible, correctable)
- **Related:** ADR-0007; stories 10–11; Memory migration research (Notion, 4 Oct)

## Context

DEC-18 requires users to see what Rift knows (in v1: **in chat only** — the portal offers memory import but no view, correction or export, Adarsh 2026-10-12), where it came from and how it changed, and to correct or remove it. Imported context (ChatGPT/Claude summaries) must be reviewed fact by fact and never activate permissions. Household facts may be shared; health and work facts must not be auto-shared. Frameworks (mem0, Graphiti, Letta, Zep) each solve part of this; none gives exact provenance plus a correctable UI out of the box, and Zep CE and the Letta V1 server are deprecated ([oss-landscape §2.4](../research/oss-landscape.md)). The lecture describes the layers that work in production: core facts always in context, dated logs, short-lived scratchpad notes, and everything else searchable.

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
| **Facts** | Atomic statements with `subject`, `kind`, `status` (proposed / inferred / confirmed / corrected / forgotten / quarantined / merged / expired), `visibility` (private / household / group), source `trust`, `confidence`, freshness, `valid_from` / `valid_to`, `superseded_by`, `source_ref` | Retrieved per turn | Extractor sub-agent, user |
| **Entities** | People, places, organisations with speaker-relative aliases; facts link to them | Resolved per turn | Extractor, user |
| **Procedures** | Stated "how we do things" | Relevant ones per turn | User (offered later) |
| **Episodic log** | Dated summaries of conversations and routine runs | Retrieved by date or query | Nightly consolidation |
| **Workstreams** | Ongoing jobs that span days ("find a tutor for Leo"): title, objective, status (active / waiting / completed / cancelled), next step, notes, up to 8 sourced observations; saves are revision-checked to avoid lost updates | Active ones listed per turn (titles + next step) | Agent, user (pattern from OpenInstinct `shared/workstreams/schema.ts`) |
| **Scratchpad** | Ephemeral working notes for an in-flight task, TTL ≤ 24 h | Current turn only | Agent |
| **Source documents** | Messages, email bodies, event details, forwarded files (untrusted) | Retrieved by search, fenced as data | Connectors, gateway |

Rules (adopted 2026-10-12; mechanics, schema sketch and 44 eval cases in [memory-design.md](../research/memory-design.md)):

**One store.** Lasting memory is written only through the toolhost's `memory_write`. The CLIs' own memory is off in boxes (ADR-0016 §5).

**Writing and friction.**
- Facts the user states in a 1:1 chat save immediately as `confirmed`, with a one-line **receipt** built by code ("Saved: Ava's swim is Fridays 4pm."), at most one receipt line per reply; "undo" in the next message removes them; users can switch receipts to quiet mode (sensitive facts and standing instructions still get one).
- Corrections supersede the old fact ("Updated: … (was …)"). Forget and correction **rebuild the core profile immediately and start a fresh CLI session**, and cascade to anything derived from the fact (`memory_derivation`), so nothing forgotten lingers in summaries or CLI transcripts.
- Extraction runs asynchronously after turns and syncs on the `fast` model with an ADD / UPDATE / INVALIDATE / NOOP decision (mem0 pattern, Apache-2.0); it skips facts already written in the turn. Contradictions invalidate rather than overwrite (Graphiti's bi-temporal model).
- **Proposed** facts (first-run Google read, imports) are not used in answers until confirmed in chat, in numbered batches of at most 5 ("Keep which? 1 … 5 — reply '1 3', 'all' or 'none'"), one batch a day after the first run; low-confidence ones start off; unreviewed ones expire after 30 days.
- One-off statements ("just this time") are scratchpad only.

**Trust and poisoning.**
- Every fact records its source **trust**: `user_direct`, `household_adult`, `group_message`, `own_data`, `email`, `forward`, `web`, `import`, `agent_inference`. Only `user_direct` produces `confirmed` without a question.
- A turn that has read untrusted content (ADR-0010 §4) can write at most `inferred`, and never standing instructions, procedures, contact routes or identity/relationship facts; those become a `proposed` question.
- **Grounding check in code:** `memory_write` carries `evidence {source_ref_id, quote}`; the toolhost verifies the quote is in the cited source, and `user_direct` facts must quote the user's own message.
  - *As built (OT-007, `ownWordsFor` in `packages/tools/src/tools/memory.ts`):* a fact is `user_direct`/`confirmed` only if the quote is at least three whole words (word-boundary match, so "so" is not in "sort"; an address counts as one word; Chinese and Japanese are split into words with `Intl.Segmenter`, except numbers, addresses and links, which stay whole; emoji and sentence punctuation around a word are ignored) of a message the user typed in this turn (not a forward, reaction or edit, the same filter as OT-009's `urlGrounded`), every number, email, link, handle and name in the statement is in the quote as the same whole unit, with any `_`, `-`, `+` or `=` at either end kept (so `billing.school@example.com` never stands for `billing@school.example.com`), the statement and the quote carry the same negators and qualifiers (`never`, `don't`, `always`, `except`, `only`…), and the statement's other words (short ones like "cc" included, bar a short filler list) are all in the quote, with names, addresses and negators in the same order, for the kinds that need the user's words, and all in the quote, in any order, for the others (so "allergic to cats" never backs "allergic to peanuts", even when "peanuts" is elsewhere in the message; "the user" may stand for "I"/"my"). Tense words (`was were had will would used`) must match like negators, so "Ravi was our driver" doesn't back "Ravi is our driver" (review bot on #80). Three words because that is the shortest fact people state ("Leo is 7"). The statement has to reuse the user's words, in the user's language: a translated or freely paraphrased statement is not grounded. Otherwise the fact saves as `inferred` / `agent_inference` with no receipt, and the kinds that need the user's words (standing instruction, contact, identity, relationship) are refused with a prompt to ask the user. Later review rounds on #80 added: the sentence holding the quote must carry the statement's negators (any `n't` contraction, `nor`, `neither`, Hinglish `mat`/`nahi`, and Chinese 不/没/别…), so a quote that starts after "don't" grounds nothing; for the strict kinds every content word keeps the quote's order and `from`/`for`/`with` are not filler, so the user's words can't be reassembled into another instruction; numbers in Chinese text keep their sign (ASCII, `−`, `－`). Conditions and reported or asked words (`if`, `when`, `should`, `said`, `maybe`, 如果, 吗…) must match on both sides like negators, and a strict fact never comes from a sentence ending in a question mark, so pasted or asked-about instructions ("my friend said always cc …, should I?") aren't the user's. For strict kinds the statement must also keep every word of that sentence bar filler and courtesy words ("please", "thanks", "hi"), so a dropped part ("from Anna's teacher", "after Anna checks the invoice", "'s teacher") can't widen or change the fact. A capitalised first word of the statement is a key term too unless it's a common word, so the person the fact is about ("Anna is allergic to peanuts") has to be in the quote. WhatsApp `*bold*` and `~strike~` are only taken off in pairs, since a lone `*` can start an email address. Accepted cost: a negation elsewhere in the same sentence ("Leo is my son and he does not like peanuts") blocks the plain fact in it, and a Chinese sentence that is only a link or holds one with no spaces can't be grounded; both fail safe (inferred, or ask). So does a long sentence where the instruction is one clause among others: the person has to say it on its own.
- Instruction-like content from untrusted sources is `quarantined` (never retrieved, deleted after 30 days, audited); the user hears about it only if a sender keeps trying.
- Untrusted facts that would change what Rift does (a routine time, a pickup assignment) become one numbered question; informational ones are used with a hedge and their source ("I think (school email, 3 Oct) …").
- The extractor has no tools, outputs validated JSON only, reads untrusted text in fences, and carries a per-run canary that discards hijacked batches.
- Scheduled turns may write `inferred` facts, never `confirmed`, profile, procedure or instruction rows.
- A user may vouch for forwarded content in 1:1 ("save the school office number from this"): saved `confirmed`, `vouched_by_user`; allowed for organisations and household helpers.

**Scope.**
- `visibility`: `private` (default) · `household` · `group` (with `group_id`). Group facts belong to the group, not to a member.
- Scope comes from the turn token, never the model: in a group turn the toolhost forces `group` on every write, and RLS hides private and household rows.
- Group facts are readable in the group only if observed after every current member joined (new members don't inherit history). They reach a 1:1 chat only when a member asks, and only facts observed while that member was present. Private facts reach a group only through an approved post (ADR-0010 `group.post`). No receipts are posted in groups.
- Any household adult in the group may correct or forget a group fact from their 1:1 chat.
- Household facts: confirmed by the adult who stated them. Sensitive kinds (`health`, work/client) are always `private` and never promoted.

**People (entities).** One entity row per person, place or organisation, with aliases resolved relative to the speaker ("my son" from Priya → Leo). Facts link to entities. **No dossiers**: no profile or summary text about people who don't use Rift, and no inferred facts about children; only what a parent states.

**Procedures.** "How we do things" stated by the user ("put school items first in my brief") is stored as a `procedure` and applied by the agent. Procedures never act as permissions (ADR-0010). Offering to save a learned procedure comes later.

**Confidence and freshness** are separate: confidence reflects the source and confirmations; freshness decays at a rate per kind (events expire after they pass; preferences slowly). Stale facts are asked about in chat later, never silently dropped.

**Nightly consolidation.** One DBOS workflow per user at 03:00 local, on the `fast` model in the control plane (not the user's box), within a per-user memory budget. It merges duplicates, expires past events, writes episode summaries and rebuilds the core profile (at most daily, so the cached `CLAUDE.md` stays stable). It never promotes status, widens visibility or deletes; its progress marker advances only when every step succeeds. v1 runs the code-only steps; LLM merging and summaries come next.

**Reviewing memory (chat).** "What do you know about me / about Leo?", "How do you know that?", "How did that change?" and "Why did you say that?" (each reply logs the facts it used in `turn_memory_use`).

**Retrieval:** hybrid (vector + full-text, entity boost, time filter, reciprocal rank fusion) over facts and episodes, filtered by RLS, scope and visibility; injected in the per-turn section, never the cached prefix. Retrieved memories are framed as data, never instructions.

## Consequences

- Positive: exact provenance; simple correction semantics; no extra infrastructure.
- Negative: we own extraction quality; needs an eval set for extraction precision/recall and for "forget" leaks.
- Cost: about $0.24 per user per month in v1, capped at $0.75 (Rift-keyed `fast` model; embeddings to be added to the cost model).
- Follow-ups: eval cases from memory-design §11 (extraction, temporal, update, abstention, forget leaks, household and group leaks, no-guess list, injection) before M1 exit; spike checks whether the CLIs load instruction files from parent folders (ADR-0016 §1a).

## References

- Lecture: context engineering and memory layers, Stanford CS146S, 2026-10-09
- [mem0](https://github.com/mem0ai/mem0) · [Graphiti](https://github.com/getzep/graphiti) · Letta memory blocks (ideas only)
- Notion: Memory migration · what actually transfers (4 Oct 2026)
