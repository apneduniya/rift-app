---
name: otie-babysit
description: Take a rift-app PR from opened to mergeable by working through the review bot's and humans' comments and CI failures, one round at a time. Use after opening a PR, or when asked to babysit, address review comments or fix CI on a PR.
---

# Babysit a PR

Follow tstack's `babysit-pr` skill (install: `docs/engineering/workflow.md`, "Shared skills"). It covers waiting (`watch_pull_request` in T3 Code, `pr-wait` elsewhere), verifying findings, flaky CI and rebasing. This file only adds what is specific to rift-app.

- **Our reviewer is the Otie review bot,** not Greptile or Macroscope. It posts one PR review starting with `<!-- otie-review-bot -->` about 10 minutes after each new head. With `pr-wait`, use `--until green`, then read the bot's latest review for the current head before you call the PR ready.
- **Check each finding against the code** (`otie-review` evidence rule). Fix the real ones with the smallest change and add a test when it was a bug. Answer the rest on the PR with a reason (`leaving-pr-comments`).
- **CI is local** (GitHub Actions is off; `docs/engineering/workflow.md`, "CI (local)"). After each push, run `scripts/ci/local.sh <pr>`. It posts `local/check` and `local/secrets` on the head. Before calling the PR ready, run `--full` once on the final head if it changes `apps/` or `packages/`. Never skip or delete a test to get green. Failed GitHub Actions jobs saying "not started because recent account payments have failed" are from before Actions was turned off: ignore them.
- **Push new commits, never force-push.** The bot reviews every new head.
- **Stop after 3 rounds (5 for risk lane).** If findings still come, write down what is left and hand it to Adarsh.
- **Ready when** the merge gate in `docs/engineering/workflow.md` passes. Post a short summary on the PR: what changed after review, and which findings were answered rather than fixed. Tell Adarsh it's ready. Only he merges, except as `workflow.md` allows.
