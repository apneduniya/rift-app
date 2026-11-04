---
name: otie-fix
description: Fix a bug or build a small change in rift-app the proven way (reproduce, failing test or eval, smallest fix, re-run, evidence) and open a small PR into launch. Use for any bug fix or standard-lane change.
---

# Fix it with proof

No reproduction, no fix. The PR has to show the failure before and the pass after.

## 1. Understand

- Restate the bug and the expected behaviour. Read the issue, the code path, the ADR for the area, and `docs/solutions/` for earlier lessons.
- If it touches a risk path (`docs/engineering/workflow.md`), stop and confirm the plan with Adarsh before writing code.

## 2. Branch

```bash
git fetch origin && git switch -c fix/ot-###-slug origin/launch   # or feat/…, one worktree per task
pnpm install
```

## 3. Reproduce

Pick the cheapest faithful reproduction:

| Bug kind                                 | Reproduce with                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| Logic, policy, tools, DB/RLS             | A Vitest test next to the code (DB tests use Testcontainers; see `packages/db/README.md`) |
| Agent behaviour (what Otie says or does) | An eval case in `packages/evals` first, then `pnpm evals`                                 |
| Chat flow end to end                     | `pnpm dev:up`, then `node scripts/dev/say.mjs Priya "…"`, and save the transcript         |
| Portal UI                                | `pnpm dev:up` plus a Playwright spec or screenshot at 390 px and 1440 px                  |

Run it and **watch it fail** for the reason in the report. If it doesn't fail, you haven't found the bug yet.

## 4. Fix

- Smallest change that fixes the cause, not the symptom. No drive-by refactors.
- Prefer fixing at the highest layer: a type or schema constraint over a runtime check, and code over a prompt instruction.
- Keep the hard rules in AGENTS.md: fence untrusted text, keep credentials out of model context, use the action policy for anything outward, keep reply-first.

## 5. Prove

```bash
pnpm check            # must be green
pnpm evals            # if prompts, tools or models changed
```

Re-run the reproduction and watch it pass. For UI, take before and after screenshots.

## 6. Open the PR

- Under 500 changed lines. Title `OT-###: …` or `RIFT-##: …`.
- File it with tstack's `file-pr` skill, base `launch`, and fill `.github/pull_request_template.md`, including the proof.
- Risk lane: post the blast-radius map as a PR comment and list the risky hunks (file:line) under "Lane" for Adarsh to read.
- The review bot comments within about 10 minutes. Then follow `otie-babysit`.

## 7. Leave a lesson

If the cause could recur, run `ce-compound` (compound-engineering). It picks the strongest guard (a test, a lint rule or a `docs/solutions/` entry) and writes it in the same PR.
