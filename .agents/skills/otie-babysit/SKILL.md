---
name: otie-babysit
description: Take a rift-app PR from opened to mergeable by working through the review bot's and humans' comments and CI failures, one round at a time. Use after opening a PR, or when asked to babysit, address review comments or fix CI on a PR.
---

# Babysit a PR

1. **Collect what's new since the last push:**
   ```bash
   gh pr view <n> -R apneduniya/rift-app --json headRefOid,reviews,comments,statusCheckRollup
   gh api repos/apneduniya/rift-app/pulls/<n>/comments
   ```
   Ignore comments on older commits that are already resolved.
2. **For each finding,** check it against the code (`otie-review` evidence rule).
   - Real: fix it with the smallest change. Add a test when it was a bug.
   - Wrong or out of scope: reply on the thread with the reason. Never ignore a finding silently.
3. **CI failures:** read the failing job's log (`gh run view <id> --log-failed`). Tell real failures apart from flaky ones. Re-run a flaky job once (`gh run rerun <id> --failed`). Never skip or delete a test to get green.
4. **Push** the fixes as new commits (no force-push), then wait for the bot's next comment. It reviews every new head.
5. **Stop** after 3 rounds (5 for risk lane). If findings still come, write down what is left and hand it to Adarsh.
6. **Ready when** the merge gate in `docs/engineering/workflow.md` passes. Post a short summary on the PR: what changed after review, and which findings were answered rather than fixed. Then tell Adarsh it's ready. Don't merge it yourself.
