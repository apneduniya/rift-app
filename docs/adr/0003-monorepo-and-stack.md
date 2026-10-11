# ADR-0003: Build a TypeScript monorepo (pnpm + Turborepo) on Node 26 LTS

- **Status:** Accepted (Harshith, 2026-10-11). Bootstrap runs on Node 24 LTS (installed locally); move to Node 26 after it becomes Active LTS on 2026-10-28, per the fallback clause below
- **Date:** 2026-10-11
- **Deciders:** Harshith
- **Notion record:** to be logged; supersedes the codebase question in DEC-8 / RIFT-7 for this repo (clean rewrite, no code from rift-app or the Warocky fork)

## Context

Rift is a clean rewrite (founder decision 2026-10-11). It needs a web portal, a WhatsApp gateway and a workflow worker that share domain types, database schema, the agent harness and channel adapters. The team is small (one engineer, a tech lead, coding agents). Next.js is required for the portal. The strongest libraries for each layer (Baileys, Vercel AI SDK, DBOS, Drizzle, Better Auth) are TypeScript.

## Decision drivers

1. One language end to end so types flow from DB to UI to tools.
2. Shared packages without publishing.
3. Fast, cached CI.
4. Easy for coding agents to navigate.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **pnpm workspaces + Turborepo** | Strict dependency isolation, task caching, used by next-forge | One more tool |
| npm/yarn workspaces only | Fewer tools | No task graph/caching |
| Nx | Powerful generators | Heavier, more config |
| Polyglot (Go gateway, TS rest) | whatsmeow maturity | Two toolchains for a tiny team |

## Decision

- **Language:** TypeScript 6.0 (the last JavaScript-based compiler; move to the native TypeScript 7 once Next.js and our tooling support it), `strict: true`, `noUncheckedIndexedAccess: true`, ESM only. *(Was 5.x when proposed; updated at bootstrap, 2026-10-11.)*
- **Runtime:** Node.js 26 for all services. Node 26 becomes Active LTS on 2026-10-28 and is supported to 2029-04-30; Node 24 enters maintenance on 2026-10-20 ([Node release schedule](https://github.com/nodejs/Release)). Next.js 16 requires Node ≥ 20.9. Confirm Next.js 16.4, Baileys and DBOS run on Node 26 during repo bootstrap; fall back to Node 24 (maintenance until 2028-04-30) if not.
- **Package manager:** pnpm with workspaces; **task runner:** Turborepo.
- **Layout:**

```text
apps/
  web/        Next.js 16.4 portal + OAuth callbacks + webhook intake (web chat later)
  worker/     DBOS app: agent turns, routines, sync, approvals
  gateway/    WhatsApp (Baileys) session owner + outbox consumer
  toolhost/   Rift MCP server for boxes (ADR-0016)
  box/        box image: box agent + pinned, unmodified Claude Code and Codex CLIs
  browser/    browser VM image: headless Chromium + controller (ADR-0018)
  vault/      vault service + secure form origin (ADR-0017)
packages/
  core/       domain types, zod schemas, errors, ids, time
  db/         Drizzle schema, migrations, RLS policies, DAL helpers
  agent/      harness: context assembly, tool registry, policy, prompts, skills loader
  channels/   ChannelAdapter interface + whatsapp, web, telegram adapters + renderers
  connectors/ google (oauth, calendar, gmail, push)
  memory/     extraction, retrieval, compaction
  models/     model router (AI SDK providers), usage metering
  ui/         shadcn/ui components, design tokens
  config/     eslint, tsconfig, env schema
  observability/ logger, tracing, metrics
  evals/      eval datasets + runners
skills/       versioned markdown skills loaded by the agent
infra/        AWS CDK app
docs/         this documentation
```

- **Scaffold:** `create-next-app@16.4` for `apps/web`; borrow structure (not code we don't need) from [next-forge](https://github.com/vercel/next-forge) (MIT, currently on Next 16.1.6 — we target 16.4).
- **Core libraries:** Drizzle ORM (Apache-2.0), zod, Vercel AI SDK, DBOS Transact (MIT), Better Auth (MIT), Baileys (MIT), Vitest, Playwright.
- **Licence rule:** only MIT / Apache-2.0 / BSD / ISC / PostgreSQL / MPL-2.0 (unmodified) code may be copied or depended on without review. AGPL, GPL, SSPL, BSL, Elastic, "source-available" and unlicensed code is never copied (see [oss-landscape §4](../research/oss-landscape.md)).

## Consequences

- Positive: shared types and tooling; agent-friendly layout; one CI pipeline.
- Negative: Baileys in Node is less battle-tested than whatsmeow in Go; accepted (ADR-0002 fallback).
- Follow-ups: repo bootstrap ticket; CI with lint, typecheck, test, build, eval-smoke; Renovate for dependency updates.

## References

- [Next.js 16 upgrade notes](https://nextjs.org/blog/next-16) · [Next.js 16.4](https://nextjs.org/blog/next-16-4)
- [oss-landscape.md](../research/oss-landscape.md)
