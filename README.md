# Rift

A proactive personal agent that lives in WhatsApp. It remembers the context of your life, tells you what needs attention, and helps finish the work. A general agent built for families first — and it never acts on your behalf without showing you exactly what it will do.

> **Status (2026-10-11):** documentation phase. No application code yet. The PRD, architecture and ADRs are under review; implementation starts after sign-off.

## Documentation

- [Docs index](docs/README.md) — start here
- [Product requirements (PRD)](docs/product/prd.md)
- [System architecture](docs/architecture/overview.md)
- [Architecture decision records](docs/adr/README.md)
- [Threat model](docs/security/threat-model.md)
- [Engineering conventions](docs/engineering/conventions.md)
- [Open questions](docs/open-questions.md)

## Planned stack (pending ADR acceptance)

TypeScript monorepo (pnpm + Turborepo, Node 24, 26 after LTS) · Next.js 16.4 portal · WhatsApp via Baileys in a dedicated gateway · DBOS durable workflows on Postgres · Postgres + pgvector + Drizzle with row-level security · each user's own Claude Code or Codex account runs their agent in a per-user micro-VM (Boat for v1, own Firecracker fleet later) · v1 on one AWS server in ap-southeast-1 behind Cloudflare (≈ $61/month infrastructure).

## Working on Rift

Humans and coding agents: read [AGENTS.md](AGENTS.md) first.
