# ADR-0001: Record technical decisions as ADRs linked to the Notion Decisions Log

- **Status:** Accepted
- **Date:** 2026-10-11
- **Deciders:** Harshith (tech lead)
- **Notion record:** to be logged (DEC-23 suggested)
- **Related:** DEC-4 (Harshith owns technical calls), DEC-7 (Notion is the single tracker)

## Context

The Rift Decisions Log in Notion is the team's single record of decisions (SOP §2, §5). It records *what* was decided and *who* decided. It does not hold the technical reasoning, options and consequences that engineers and coding agents need next to the code. The Notion reconciliation page warns that "adding a second team decision log would recreate the fragmentation."

## Decision drivers

- One canonical place for "what was decided".
- Technical rationale must live in the repo, versioned with the code it explains, readable by coding agents.
- No duplicate decisions that drift.

## Decision

1. Notion's Decisions Log stays canonical for **what** was decided and **who** decided.
2. Repo ADRs in `docs/adr/` hold the **why and how** of technical decisions: context, options, consequences, validation.
3. Every ADR names its Notion `DEC-##` (or "to be logged"). Every technical DEC row links back to its ADR.
4. ADR statuses: `Proposed` (open for the tech lead) → `Accepted` → `Superseded by ADR-XXXX` / `Deprecated`. Accepted ADRs are never edited in substance; a change is a new ADR that supersedes.
5. Decisions already made in Notion are recorded as `Accepted (DEC-##)` and are not reopened in the repo. Where research contradicts a Notion decision, the ADR says so and the founders re-decide in Notion.
6. A PR that changes architecture, a vendor, a security boundary or a data model must reference an ADR (new or existing).

## Consequences

- Positive: engineers and agents get rationale next to code; Notion stays the single decision index.
- Negative: two places to update when a decision lands. Mitigation: the PR template asks for the DEC link.

## References

- [MADR](https://adr.github.io/madr/) structure, adapted.
- Notion: SOP — How we build Rift; Where everything lives.
