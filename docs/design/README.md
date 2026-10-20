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
- **Where this copy differs from the pinned commit (AGENTS.md: no real emails or phone numbers).** The demo addresses on real mail domains were replaced with `example.com` addresses:
  - Maya's personal Gmail address → `maya@example.com`
  - Maya's work address on a Singapore domain → `maya.work@example.com`
  - Arjun's work address on the same domain → `arjun@example.com`

  The replacement was made in `index.html`, `app.js`, `portal-data.js`, `qa/handoff-layout.json` and `qa/layout-polish/layout-check.mjs`. Three review sheets showed those addresses:
  - `message-all-widths.jpg`
  - `narrow-after.jpg`
  - `pages-1440-after.jpg`

  They were regenerated from this scrubbed copy with Shaurya's own `layout-check.mjs shots` and `make-review.mjs`, in headless Chromium, on 20 Oct. The longer `maya.work@example.com` makes some of the prototype's own "head doesn't move" checks report a few pixels when re-run; that's expected.

  `school-1440-before-after.jpg` is unchanged: it shows no addresses, and its "before" capture isn't available. `aarav.r@school.example` was kept, because `.example` is a reserved domain.

  No phone numbers appear, only the fictional last four digits (4567, 8812, 2290). Every other file is byte-for-byte the pinned commit. Shaurya has been asked to make the same change upstream.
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
