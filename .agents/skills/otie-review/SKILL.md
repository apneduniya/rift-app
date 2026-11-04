---
name: otie-review
description: Review a rift-app diff or PR for real bugs, security holes and broken rules, reporting only findings backed by evidence in the code. Use when asked to review a PR, a branch, or another reviewer's findings, and in the review bot.
---

# Review an Otie change

The goal is findings someone can act on, not volume. A wrong finding costs more than a missed nit.

## 1. Scope

- Diff against the base: `git diff origin/launch...HEAD` (or the PR's base). Read the PR description and the issue it fixes.
- Skip lockfiles, generated migration snapshots (`packages/db/migrations/meta/`) and formatting-only hunks.
- Note the lane. Any risk path (`docs/engineering/workflow.md`) means read every hunk of it, slowly.

## 2. What to look for, in order

1. **Hard rules in AGENTS.md:** secrets or real personal data committed; a send, booking or change that skips the action policy; credentials in model context; untrusted text entering a prompt unfenced or escaping the fence; a message to someone who hasn't messaged Otie.
2. **Data isolation:** RLS policies (`USING` and `WITH CHECK` both), definer functions, queries that bypass `withUser`, cross-household references.
3. **Taint and approvals:** does untrusted content reach a tool that sends, stores standing instructions, creates routines, or opens URLs without a card?
4. **Correctness:** wrong conditions, off-by-one, time zones (users are in +05:30, +05:00, +08:00), missing awaits, crash or restart safety (outbox, DBOS workflows), idempotency.
5. **Tests and proof:** does a test fail without the change? Is an eval added for an agent-behaviour change?
6. **Conventions:** `docs/engineering/conventions.md` (layer boundaries, no `any`, logger, migrations with RLS).

## 3. Evidence rule

Keep a finding only if you can name the file and line and explain the concrete failure: an input or sequence, and the wrong result. "Could be risky" with no path is dropped. When checking another reviewer's findings, verify each against the code yourself, and drop or correct any you can't confirm.

## 4. Output

```
**<P0–P3> · <one-line title>** — `path/to/file.ts:123`
What breaks: <input/sequence → wrong result>
Fix: <smallest change>
```

Order by severity, then a one-line verdict: **Looks good**, **Fix before merge** (any P0/P1, or a hard-rule break), or **Fix or answer** (P2/P3). If there are no findings, say so plainly, and list what you checked.
