# Design

| File | What it is |
|---|---|
| [otie-ui-integration.md](otie-ui-integration.md) | How Shaurya's approved Otie UI maps onto `apps/web`: route-by-route buckets, copy mismatches, hard constraints, foundation plan and work packages |
| [pr17-review-draft.md](pr17-review-draft.md) | Draft review of Shaurya's PR #17. Not posted. |
| [otie-ui-prototype/](otie-ui-prototype/) | Reference copy of the clickable prototype (see below) |

## `otie-ui-prototype/`: read-only design spec

- **Source.** Shaurya's prototype repository, branch `otie-ui` (PR #17). That history is unrelated to this repo, so it was never merged. The branch was fetched as `refs/remotes/shaurya/otie-ui`, and this copy is the folder `prototypes/otie-onboarding` from it.
- **Pinned commit.** `1c8a311ae3544c97d373c7ef0b68d31e9a6888da` (18 Oct 2026, "Record fresh responsive geometry checks for UI handoff").
- **What was left out.** `node_modules/`, `package-lock.json` and `edits.jsonl`. The prototype's `package.json` is kept as `package.prototype.json`, so pnpm never treats this folder as a workspace package.
- **What was not changed.** Every other file is byte-for-byte the pinned commit. That includes the demo data: the fictional "Tan family" uses addresses on real mail domains such as `gmail.com`, and those addresses also appear in the QA results and possibly in the review JPGs. We have asked Shaurya to switch them to `example.com` (see the PR review draft). Don't copy them into fixtures.
- **What it is for.** It is a design spec: the look, copy, states and motion that `apps/web` reproduces. It is **never served** by the app. Nothing here is imported, bundled or deployed, and the prototype's JavaScript is never injected into the portal.
- **Tooling.** It sits outside the pnpm workspace (`apps/*`, `packages/*`), the tsconfig globs and the licence gate (which reads only installed dependencies). oxlint and Prettier both ignore `docs/`.

### Looking at it

Don't run it from this folder. Its `serve.mjs` has an edit endpoint (the E key) that rewrites `index.html` in place. Extract the pinned copy somewhere else instead:

```bash
mkdir -p /tmp/otie-proto && git archive 1c8a311 prototypes/otie-onboarding | tar -x -C /tmp/otie-proto
node /tmp/otie-proto/prototypes/otie-onboarding/serve.mjs   # http://localhost:4321 (localhost only)
```

If the commit isn't in your clone, `docs/design/otie-ui-prototype/` has the same files. Copy that folder to `/tmp` first.

- Onboarding: `http://localhost:4321/`
- Portal: `http://localhost:4321/portal.html#/home`. The Prototype pill switches between viewers, states and reduced motion.
- Shaurya's review sheets are in `qa/layout-polish/review/`.
