# AGENTS.md — working on Rift

Instructions for coding agents and humans. Keep this file short; details live in `docs/`.

## Project state

Documentation phase (2026-10-11). Do not scaffold or write application code until the tech lead (Harshith) confirms the docs. When building starts, this file gains a "Commands" section.

## Read before changing anything

1. `docs/README.md` — doc map and sources of truth
2. `docs/product/prd.md` — what we are building and why
3. `docs/architecture/overview.md` — how it fits together
4. The ADR for the area you touch (`docs/adr/`)
5. `docs/engineering/conventions.md` — coding, testing and PR rules

## Sources of truth

- Decisions (what/who): Notion Rift Decisions Log (`DEC-##`). Technical rationale (why/how): `docs/adr/`.
- Tasks: Notion Rift Build Board (`RIFT-##`). Do not create tickets elsewhere.
- If code, docs and an ADR disagree, the Accepted ADR wins; fix the others in the same PR or raise it.

## Hard rules

- **Never** commit secrets, real phone numbers, emails, account ids, or screenshots with personal data. Use fictional fixtures.
- **Never** add a tool that sends, books, or changes commitments without going through the action policy (ADR-0010).
- **Never** put credentials or tokens into model context; resolve them server-side.
- **Never** let untrusted content (emails, forwards, group messages) enter a prompt unfenced.
- **Never** message a WhatsApp identity that has not messaged Rift first (ADR-0002, ADR-0015).
- **Never** copy code under AGPL/GPL/SSPL/BSL/Elastic/source-available/no licence (see `docs/research/oss-landscape.md` §4).
- Architectural, vendor, security-boundary or data-model changes need an ADR (`docs/adr/0000-template.md`).
- Docs change in the same PR as the behaviour they describe.

## Next.js

When working in `apps/web`, read the version-matched docs in `node_modules/next/dist/docs/` before writing code. Next.js 16 has breaking changes from older versions (`proxy.ts` replaces `middleware.ts`; async request APIs; Cache Components).

## Definition of done

Acceptance criteria on the board met · tests and relevant evals pass · docs/ADR updated · PR reviewed and merged by someone other than the author · deployed to staging.
