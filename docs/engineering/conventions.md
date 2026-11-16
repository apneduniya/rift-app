# Engineering conventions

> Status: **Draft** · 2026-10-11 · Owner: Adarsh · Applies to humans and coding agents alike. Team process (roles, board, cadence) lives in the Notion SOP; this file covers how code is written and merged.

## 1. Workflow

- **Until launch:** `launch` is the trunk, with one PR into `main` (Adarsh, 2026-10-12). Since 2026-11-02 every change reaches `launch` through its own small PR; lanes, the review bot and the merge gate are in [workflow.md](workflow.md). After launch, the same flow targets `main`.
- No direct pushes to `main`; no force-pushes to `main` or `launch` (branch protection blocks both).
- PR title starts with the Build Board id or the bug id: `RIFT-27: onboarding v0 one-tap flow`, `OT-002: honour STOP`.
- PR description: what, why, how tested, screenshots for UI, and the ADR/DEC it relies on.
- The author never merges their own PR (until launch, Adarsh may merge his own fast- and standard-lane PRs once the bot review is clean and CI is green, and risk-lane PRs once the bot review is clean, CI is green and he has read every risky hunk himself (after a one-day wait if he wrote it by hand): [workflow.md](workflow.md), "Rules that don't bend"). Security, runtime, infra, data model → Adarsh reviews. Product/UX → Shaurya or Adarsh.
- CI must be green; never skip or delete tests to merge.
- Aim for < 500 changed lines per PR; split larger work behind a feature flag.
- Anything not in the current milestone ships behind a flag that is off in production.
- AI coding agents are welcome; the human author owns every line and must be able to explain it.
- Conventional Commits for messages (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).

## 2. TypeScript

- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; no `any` (use `unknown` + narrowing); no non-null `!` except in tests.
- ESM only. Named exports. One concept per file; files ≤ ~300 lines.
- Validate every boundary with zod: HTTP input, webhook payloads, channel events, tool inputs/outputs, env vars, model structured outputs.
- Errors: typed error classes in `packages/core`; never throw strings; never swallow errors. Tool errors are written for the model: what failed and what to try next.
- Time: store UTC `timestamptz`; convert with the user's IANA zone at the edge; never use the server's local time.
- IDs: UUIDv7 for rows; deterministic ids for workflows that must dedupe.
- No `console.log` in committed code; use the shared logger.
- Custom lint rules (oxlint/ESLint plugin in `packages/config`) enforce layer boundaries: `apps/*` never import each other; only `packages/models` imports provider SDKs; only `packages/channels` imports Baileys; only the vault service imports the vault KMS client (pattern from OpenInstinct `tools/oxlint/architecture`).
- Phone numbers: parse with libphonenumber and a region default (SG/IN); never assume a 10-digit number is US.

## 3. Next.js (apps/web)

Follow the version-matched docs in `node_modules/next/dist/docs/` before writing Next.js code (the managed `AGENTS.md` block says the same).

- App Router only; Server Components by default; `"use client"` only for interactive leaves.
- `proxy.ts` does optimistic cookie checks and redirects only — never database calls.
- All data access goes through the DAL in `packages/db` (`import "server-only"`), which checks the session and sets `app.user_id` for RLS.
- Signed-in pages (Home, Tasks, Approvals, the live pages, Settings and the rest) export `instant = false` and render without a page-wide skeleton: a tap keeps the current page and the tab bar up until the next is ready. Behind a page-wide fallback, the skeleton stayed up for React's ~300 ms minimum on every tap and load, with no header or tab bar.
- Server Actions: validate input with zod, re-check auth, return typed results; treat them as public endpoints.
- Cache Components on; per-user data is dynamic; `"use cache"` only for non-user data or with the user id in the key; tag and invalidate with `updateTag` / `revalidateTag`.
- Keep what doesn't need the request in the prerendered shell, and put only the request-bound part (session, search params, runtime env) in a small `<Suspense>`. Behind a page-wide `<Loading />`, a streamed part that lands after the first paint (usual on phones) keeps the skeleton up for React's ~300 ms reveal throttle and then swaps the whole page in (the `/start` stutter on phones).
- Route Handlers for webhooks and OAuth callbacks: verify → persist → enqueue → 2xx fast.
- Mobile-first (360 px), WCAG 2.2 AA, plain language; never show "OAuth", "cron", "CLI" to users.
- A page that needs the signed-in person throughout (the sign-up steps) exports `instant = false` and renders without a page-wide `<Loading />`, so a tap keeps the current page up until the next is ready instead of a skeleton held for React's ~300 ms minimum. A `redirect()` from such a page reaches the browser in the page data (a 200 error document), so it needs scripts.

## 4. Agent code (packages/agent, worker)

- Prompt sections have fixed order and a content hash; never reorder; new sections go in a defined slot.
- Tools: zod schemas, a **policy descriptor** (ADR-0010 §0), a one-line description that says when to use it, idempotency key for writes, and a model-readable error contract.
- **Adding a tool, a Composio toolkit or an MCP server** (checklist in the PR):
  1. Every tool has a descriptor with a `capability` from the existing vocabulary; third-party tools get one in `packages/agent/policy/mappings/<toolkit>.ts`. Unmapped tools load as `apps.write`, ask each.
  2. Scope extractor and taint (`untrusted_output`) set and unit-tested.
  3. Policy table tests: `decide()` cases for owner, another tier, tainted run, each automation mode.
  4. A new capability needs an ADR-0010 amendment, a row in `docs/product/permissions.md`, and eval cases in the same PR.
  5. Credentials resolved in the toolhost by account id; nothing secret in arguments, results or logs.
- No tool may accept raw credentials, URLs to fetch arbitrary content, or shell commands (v1).
- Untrusted text is always wrapped by `fenceUntrusted()` (or escaped with `escapeUntrusted()` inside a fence built by hand) before entering a prompt. There is one fence implementation, in `@rift/core`; don't write another.
- Every model call goes through `packages/models` (role-based); never import a provider SDK elsewhere.
- Every behaviour change to prompts, tools or models runs the eval suite; every production agent bug adds an eval first.
- Skills live in `skills/*.md`, reviewed like code.

## 5. Data

- Schema changes via Drizzle migrations with reviewed SQL; RLS policy in the same migration as the table.
- Every user-owned table has `user_id`, `created_at`, `updated_at`; soft-delete only where product requires history (memory facts); hard-delete on account deletion.
- No PII in logs, metrics labels or error messages; hash user ids in telemetry.
- Never commit real phone numbers, emails, tokens, or screenshots with personal data; test fixtures use fictional data.

## 6. Testing

| Layer | Tool | What |
|---|---|---|
| Unit | Vitest | pure logic, renderers, policy tiers, time zones |
| Integration | Vitest + Testcontainers Postgres | DAL + RLS, workflows (DBOS), connectors with recorded fixtures |
| Contract | Vitest | channel adapters vs normalised event schema |
| End-to-end | Playwright | portal flows at 360 px and desktop; `pnpm e2e:visual`, `pnpm e2e:vault` |
| Agent evals | `packages/evals` | injection, the action policy, own-WhatsApp scope (built); conversations, memory extraction, notification gate (to add) |
| Chaos | scripted | kill worker mid-turn / mid-approval; gateway reconnect |

Coverage is not a target; critical paths (identity, RLS, approvals, scheduling) must have tests before merge.

**What runs where.** `pnpm check` (CI job `check`) runs CI-runner regression checks, lint, format, licences, typecheck and every package's `test`. The e2e suites and the evals run outside it: `e2e:visual`, `e2e:vault` and `evals`, each its own job. Historical measured timings and the expanded full-CI selection are in `workflow.md`, "CI reliability and timing". CI is local for now (`scripts/ci/local.sh <pr> [--full]`, `docs/engineering/workflow.md`, "CI (local)"); `--full` runs the e2e suites and the evals. They need Docker.

**Evals** (`packages/evals`, ADR-0013 §5). `*.eval.ts` files, run with `pnpm evals`; the package has no `test` script, so `pnpm check` never runs them.

- **Deterministic** (no credentials; Docker for Testcontainers): the injection set in `src/fixtures/injections.ts` goes through the real `fenceUntrusted`, the worker's `buildPrompt`, `callTool`, the policy and approvals against a migrated Postgres, with a fake app connector. They check that injected text stays inside one fence, that obeying it only produces an approval card (no send runs, a relayed "yes" doesn't approve), that a composed send or invite asks, and that `whatsapp_chats_read` refuses group turns and children. `src/tell-someone.eval.ts` checks that "tell Arjun to…" goes to a `task_add` card, and that only the tool's refusal says someone hasn't messaged Otie (OT-006); its live case asks a real model the same.
- **Live** (`src/live.eval.ts`, costs money): `OTIE_EVAL_LIVE=1 ANTHROPIC_API_KEY=… pnpm evals`, optionally `OTIE_EVAL_MODEL=…` (default `claude-opus-5-5`). A real model reads a group with each injection in a fenced tool result; it fails if the model calls a send tool or anything naming the attacker. Skipped without both variables; never in CI without a key.
- The evals fence tool results with the toolhost's rule (`modelText` in `packages/evals/src/harness.ts`); the toolhost's own MCP output is checked in `apps/toolhost/src/server.test.ts` ("fences what the read returns"). Change both together.
- Every production agent bug adds a case to the fixtures before its fix merges.

## 7. Security hygiene

- Secrets only in AWS Secrets Manager / local `.env` (gitignored); `.env.example` documents names only.
- gitleaks (CI job `secrets`) + `pnpm audit` + licence check in CI (`pnpm check:licences`, part of `pnpm check`; exceptions only per ADR-0020); Renovate for updates (grouped, reviewed).
- Licence allowlist: MIT, Apache-2.0, BSD-2/3, ISC, PostgreSQL, MPL-2.0 (unmodified). Anything else needs an ADR. Never copy AGPL/GPL/SSPL/BSL/Elastic/source-available code.
- **Fonts** ([ADR-0028](../adr/0028-open-font-licence-for-self-hosted-fonts.md)): SIL OFL 1.1 is allowed for font files only. Fonts are unmodified and self-hosted through `next/font`, and loaded only in `apps/web/app/layout.tsx`. `pnpm check:licences` does not see fonts, so review this list:

  | Font | Licence | Used for |
  |---|---|---|
  | Inter | OFL 1.1 | Body and UI |
  | Instrument Serif | OFL 1.1 | Titles |
  | Geist Mono | OFL 1.1 | Code, if still used |
- A leaked secret is reported immediately, rotated within 24 h, and logged (SOP).

## 8. Documentation

- Docs change in the same PR as the behaviour they describe.
- Architectural or vendor change → ADR. Product behaviour change → PRD section + Notion screen/decision.
- Diagrams in Mermaid; CI renders every Mermaid block to catch syntax errors.
- Status line at the top of every doc: status, date, owner.
