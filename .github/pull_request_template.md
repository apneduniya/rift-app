<!-- Title: OT-### or RIFT-##: what changed (Conventional Commit style). Keep it under 500 changed lines. -->

## What and why

## Lane

<!-- fast · standard · design · risk (docs/engineering/workflow.md). Risk if it touches any risk path.
     Risk lane: list the risky hunks Adarsh must read (file:line) and link the blast-radius map comment. -->

## Proof

<!-- Before and after: failing test or eval, simulator transcript (scripts/dev/say.mjs), screenshot for UI. "No reproduction, no fix." -->

## Relies on

<!-- ADR-#### / DEC-## / issue # -->

## Checklist

- [ ] `pnpm check` is green locally
- [ ] Agent behaviour change: eval case added and `pnpm evals` run
- [ ] Code bug: a test that fails without this fix
- [ ] Docs updated in this PR (ADR, `docs/`, AGENTS.md)
- [ ] No secrets, real numbers, emails or personal screenshots
