# AGENTS.md — working on Rift

Instructions for coding agents and humans. Keep this file short; details live in `docs/`.

## Project state

Building v1 (from 2026-10-12). ADRs 0002–0016 and 0020 are Accepted (0016 "for now"); 0017–0019 are Proposed. **`launch` is the trunk until launch, with one PR into `main`.** Since 2026-11-02 every change reaches `launch` through its own small PR (under 500 lines), not a direct push. Keep `pnpm check` green on every commit.

## How work flows

Read `docs/engineering/workflow.md`. In short:

1. **Triage** by risk into fast, standard, design or risk lane (`otie-triage` skill). A change to a risk path listed there is risk lane, however small.
2. **Build in your own branch and worktree.** For bugs, reproduce first (`otie-fix`): a failing test, eval case or simulator transcript before the fix, the same passing after it. No reproduction, no fix.
3. **Open a small PR into `launch`** with the template filled. The review bot (Codex plus Claude) comments within about 10 minutes. CI is local: run `scripts/ci/local.sh <pr>` after each push (GitHub Actions is off). Fix or answer every finding (`otie-babysit`).
4. **Adarsh merges.** Then deploy staging (`otie-deploy`) and leave a lesson behind (an eval, a test, a lint rule or `docs/solutions/`).

Skills live in `.agents/skills/` (Codex) and are linked at `.claude/skills/` (Claude Code): `otie-triage`, `otie-fix`, `otie-review`, `otie-babysit`, `otie-deploy`, `otie-watch` (the daily check of staging). They build on published skills (tstack, compound-engineering, pstack, rpi); install those once per machine as in `workflow.md`, "Shared skills".

## Commands

```bash
pnpm install          # Node 24 (see .nvmrc), pnpm 10
pnpm check            # lint + format check + typecheck + tests (what CI runs)
scripts/ci/local.sh <pr> [--full]   # CI for a PR on this machine, results posted as local/* statuses (GitHub Actions is off)
pnpm test             # Vitest via Turborepo
pnpm lint             # oxlint
pnpm format           # Prettier (docs/ is excluded)
pnpm db:up            # local Postgres 18 + pgvector on 127.0.0.1:5432
pnpm --filter @rift/db db:generate   # migrations from src/schema (see packages/db/README.md)
pnpm dev:up / pnpm dev:down         # whole stack locally with the WhatsApp simulator (http://localhost:4800) and the sign-up portal (http://localhost:3000/start); box uses RIFT_DEV_CLAUDE_CONFIG_DIR
RIFT_SHOTS=/tmp pnpm --filter @rift/web e2e   # Playwright sign-up against the running dev stack (not in pnpm check)
pnpm dev:tunnel [stop]              # public trycloudflare.com links for a quick teammate test (docs/engineering/public-dev-testing.md)
deploy/staging/whatsapp-mode.sh sim|whatsapp|status   # staging on the WhatsApp simulator or the real number (deploy/staging/README.md)
node scripts/demo/signup-video.mjs   # sign-up video on a deployed portal, portal beside the simulator phone (env in the script's header)
node scripts/dev/say.mjs Priya "hi"  # message Rift as a fake person from the terminal
pnpm --filter @rift/gateway wa:pair -- --qr   # real WhatsApp (WA_DRIVER=baileys + WA_ALLOWED_SENDERS): docs/engineering/whatsapp-live.md
pnpm check:licences                  # licence gate (ADR-0020), part of pnpm check
pnpm --filter @rift/school-sim dev   # fake MIMS/SLS for the browser runner (ADR-0025); real portals only on staging (on since 2026-11-09) until the legal check
pnpm e2e:vault                       # Vault + school-portal reads end to end in a throwaway Postgres (:55440), production portal build; not in pnpm check
pnpm e2e:visual                      # Otie UI acceptance: every route at 1440/820/390 beside the prototype, zero CSP violations (production build, :55441); not in pnpm check
pnpm e2e:install-agent              # the box agent's root installer (ADR-0037) run as root in a throwaway container: update, rollback, tokenless install and promotion, recovery; Docker; not in pnpm check
pnpm e2e:responsive                  # every route and state (long, empty, child, expired) at 320–1920 plus landscape/short: overflow, overlap, 44px taps, 16px inputs, sticky bars, dialogs, focus; findings in /tmp/otie-responsive (RESPONSIVE_SHOTS=1 for screenshots); not in pnpm check
VISUAL_SPEC=e2e/tasks.spec.ts scripts/e2e/visual.sh   # the Tasks page in a browser (tick, add, who handles what, alerts), production build; not in pnpm check
VISUAL_SPEC=e2e/family-roles.spec.ts scripts/e2e/visual.sh   # roles on Family and access (invite an adult, promote, demote, make owner; ADR-0035), production build; not in pnpm check
pnpm --filter @rift/browser-runner exec playwright install chromium   # once, for the runner's tests
pnpm evals                           # agent evals (packages/evals): injection, action policy, own-WhatsApp scope; Docker; not in pnpm check
OTIE_EVAL_LIVE=1 ANTHROPIC_API_KEY=… pnpm evals   # plus the live-model injection evals (costs money; OTIE_EVAL_MODEL to pick)
docker build -f apps/web/Dockerfile --build-arg VAULT_PUBLIC_URL=… -t otie-web .   # portal image (docs/engineering/ops-runbook.md)
sudo deploy/staging/deploy.sh        # staging server: env from SSM, build, migrate, up (deploy/staging/README.md); deploy/staging/local-proof.sh runs it locally
```

## Read before changing anything

1. `docs/README.md` — doc map and sources of truth
2. `docs/product/prd.md` — what we are building and why
3. `docs/architecture/overview.md` — how it fits together
4. The ADR for the area you touch (`docs/adr/`)
5. `docs/engineering/conventions.md` — coding, testing and PR rules

## Sources of truth

- Decisions (what/who): Notion Rift Decisions Log (`DEC-##`). Technical rationale (why/how): `docs/adr/`.
- Tasks and features: Notion Rift Build Board (`RIFT-##`). Bugs: GitHub issues with the Bug report template (`OT-###`). Do not create tickets anywhere else.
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

Acceptance criteria on the board met · tests and relevant evals pass · docs/ADR updated · PR reviewed and merged by someone other than the author (until launch, Adarsh's exception in `docs/engineering/workflow.md`) · deployed to staging.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
