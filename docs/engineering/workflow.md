# How work flows: from issue to staging

> Status: **Accepted** · 2026-11-02 · Owner: Adarsh · Applies to humans and coding agents. Replaces "all work lands directly on `launch`" (2026-10-12). Built from the team's workflow library (Theo's standard lane, poteto's verification, Kieran Klaassen's compound step, Dex Horthy's design phases).

## Who does what

| Who | Role |
| --- | --- |
| Adarsh | Lead engineer and the only senior reviewer. Owns the design and risk lanes, triage, and merging. |
| Saad | Tests Otie as a family would and files issues. Takes fast- and standard-lane fixes as small PRs. Tests risk-lane changes on staging after they ship; doesn't sign them off. |
| Shaurya | Product and UX calls, family feedback, legal checks. |
| Claude (Opus 5.5) | Default builder. Uses the skills in `.agents/skills`. |
| Codex (gpt-6.1-sol) | Default reviewer, a different model family from the builder. |
| Review bot | Runs on the team server every 10 minutes. Reviews each new PR head into `launch` with Codex and Claude, then posts one comment. |

## The pipeline

```mermaid
flowchart TD
    IN["Work comes in: Saad's issue, family feedback, Build Board RIFT id, alarm or failed eval"] --> TRI["Triage by risk (otie-triage). When unsure, one lane heavier"]
    TRI -->|"Copy, config, docs, UI polish"| FAST["Fast lane"]
    TRI -->|"Bug, small feature"| STD["Standard lane"]
    TRI -->|"New feature, cross-cutting"| DES["Design lane: ADR and DEC, Adarsh approves, thin slices behind a flag"]
    TRI -->|"Risk paths (below)"| RISK["Risk lane: blast-radius map, then design lane"]
    RISK --> DES
    DES --> STD
    FAST --> BUILD["Build in its own worktree and thread"]
    STD --> BUILD
    BUILD --> PROVE["Prove (otie-fix): reproduce, failing test or eval, fix, re-run, simulator transcript, screenshot for UI"]
    PROVE --> PR["Small PR into launch: under 500 lines, OT or RIFT id, template filled"]
    PR --> BOT["Review bot: Codex review and Claude review, only evidenced findings, one comment"]
    PR --> CI["Local CI: scripts/ci/local.sh (check, secrets; --full adds e2e and evals)"]
    BOT --> BABY["Babysit (otie-babysit): fix or answer every finding, max 3 rounds (5 for risk lane)"]
    CI --> BABY
    BABY --> GATE{"Merge gate passes?"}
    GATE -->|"No"| BABY
    GATE -->|"Yes"| MERGE["Adarsh merges (squash)"]
    MERGE --> SHIP["Deploy staging (otie-deploy): server first, then portal"]
    SHIP --> USE["Saad and the families use it"]
    USE --> REG{"Regression?"}
    REG -->|"Yes"| ROLL["Roll back to OTIE_PREVIOUS_TAG, open an issue"]
    ROLL --> IN
    REG -->|"No"| LEARN["Compound: eval case, test, lint rule, AGENTS.md line or docs/solutions entry"]
    LEARN --> IN
```

## Lanes

| Lane | What | Process | Who merges |
| --- | --- | --- | --- |
| Fast | Copy, config, docs, UI polish | Prompt directly, prove, PR | Adarsh, right after the bot comments |
| Standard | Bugs, small features | Reproduce first, failing test or eval, fix, prove, PR | Adarsh after reading the evidence |
| Design | New features, anything cross-cutting | ADR (and DEC in Notion), Adarsh approves, then slices behind a flag, each through Standard | Adarsh |
| Risk | Any change to the paths below | Blast-radius map with evidence, design lane, both bot reviewers at max effort, Adarsh reads every risky hunk, Saad tests it on staging | Adarsh, after reading every risky hunk (hand-written by him: after a one-day wait) |

**Risk paths.** A PR touching any of these is risk lane, however small. Changes to tests or fixtures alone (`*.test.ts`, `*.spec.ts`, `test/`, `e2e/`, `fixtures/`) don't count:

- `packages/db/migrations/`, `packages/db/src/schema` (RLS, data model)
- `packages/policy/`, `packages/tools/src/approvals.ts`, `packages/tools/src/tools/` when a capability or its taint handling changes
- `packages/core/src/fence.ts`, `apps/worker/src/fence.ts`, `apps/worker/src/prompt.ts` (untrusted text)
- `packages/crypto/`, `packages/vault/`, `apps/vault/`, `apps/browser/`
- `apps/gateway/` send paths, reply-first, opt-out, outbox
- `packages/channels/` (`reply-first.ts`, `outbound.ts`, `whatsapp/`): where reply-first and every outbound send are enforced
- `apps/toolhost/` (app actions through Composio, browsing, fencing tool output)
- `apps/box/`, `packages/box-*` (the agent sandbox)
- `apps/web/app/c/`, `apps/web/app/reconnect/`, sign-in, sessions, `proxy.ts`
- `deploy/`, `infra/`, `.github/workflows/`

## Rules that don't bend

- **No reproduction, no fix.** A bug PR shows the failing test, eval or simulator transcript from before the fix and after it.
- **Every agent bug adds an eval case first** (`packages/evals`). Every code bug adds a test.
- **Small PRs.** Under 500 changed lines, excluding lockfiles and generated migration snapshots. Split bigger work behind a flag.
- **Merge gate:** local CI green on the head (`local/*` statuses, below) · every bot and human finding fixed or answered with a reason · proof covers every change · branch current with `launch` · no "changes requested".
- **Merging your own PR.** Until launch, Adarsh may merge his own fast- and standard-lane PRs once the bot review is clean and CI is green. For risk-lane PRs an agent built, Adarsh is the human review: he reads every risky hunk (the PR names them) after the bot review is clean and CI is green, then merges. A risk-lane PR he wrote by hand has no second human, so it waits a day and he re-reads the blast-radius map and the bot review before merging. Everyone else never merges their own PR.
- **Squash merge** with a Conventional Commit title. No force-pushes to `launch` or `main` (branch protection blocks both).

## The review bot

- It runs on the team server (timer `otie-pr-review`), not in GitHub Actions, because the models come through the team's subscriptions there.
- It reviews PRs into `launch`, again whenever the head commit changes, and skips drafts and PRs labelled `no-bot-review`.
- **Codex** runs `codex review --base origin/launch`, read-only. **Claude** then reviews the same diff with `otie-review`, checks every Codex finding against the code, and drops anything it can't point to in the diff. One comment goes on the PR, and Adarsh gets a WhatsApp ping.
- The bot only reads code. It never runs the PR's code, installs its dependencies, or pushes. Local CI runs the tests.
- Treat its findings like any reviewer's: fix them, or reply with the reason you won't.

## CI (local)

GitHub Actions is off (`ci` and `e2e` are disabled in the repo's Actions settings since 2026-11-06; the workflow files stay as they were). Every Actions run failed on billing, and no CI runs on anyone's personal server. CI runs on the Mac of whoever owns the PR instead:

```bash
scripts/ci/local.sh <pr>          # check + secrets on the PR's head (see measured timings below)
scripts/ci/local.sh <pr> --full   # plus all browser suites and evals (see measured timings below)
```

- It checks out the PR's head in a clean worktree and runs the same steps as `ci.yml` and `e2e.yml`. Turborepo's cache is off, so the tests really run. gitleaks runs from its Docker image over the PR's commits.
- Each job's result goes on the commit as a status: `local/check`, `local/secrets`, `local/e2e (visual)`, `local/e2e (vault)`, `local/evals`. GitHub shows them on the PR like checks. Logs stay on the machine (the script prints the path).
- **When:** the author (or their agent) runs it after each push. Before merging, the head needs `--full` except for changes entirely under `docs/` or the root `README.md`; see the aggregate merge gate below. Adarsh can re-run it when he merges.
- One run at a time per machine: a second run waits for the first (the e2e suites use fixed ports).
- It runs the PR's code on your machine. Run it on team PRs only, and read anyone else's diff first.
- Needs Node 24, pnpm, a signed-in `gh` and Docker running (OrbStack on a Mac: the script takes the socket from the docker context, and `turbo.json` passes `DOCKER_HOST` and the Testcontainers settings through to the tests).
- To turn GitHub Actions back on: `gh workflow enable ci && gh workflow enable e2e`, and change this section and the merge gate back.

## Shared skills

The `otie-*` skills in `.agents/skills` hold only what is specific to this repo. For the rest they call published skills from the people this workflow is built on, so we don't maintain our own copies. Install them once per machine:

```bash
# Theo's tstack (MIT): file-pr, babysit-pr, leaving-pr-comments, sol-loop, council, full-send…
rm -rf /tmp/tstack && git clone https://github.com/t3dotgg/tstack /tmp/tstack
mkdir -p ~/.claude/skills ~/.codex/skills
cp -R /tmp/tstack/skills/* ~/.claude/skills/ && cp -R /tmp/tstack/skills/* ~/.codex/skills/

# Claude Code plugins, from the rift-app folder, scoped to this repo only
claude plugin marketplace add EveryInc/compound-engineering-plugin   # Kieran Klaassen: ce-compound, ce-plan, ce-debug…
claude plugin marketplace add cursor/plugins                         # poteto: pstack (blast-radius, tdd, verification)
claude plugin marketplace add humanlayer/skills                      # Dex Horthy: rpi
claude plugin install compound-engineering@compound-engineering-plugin --scope local
claude plugin install pstack@cursor-plugins --scope local
claude plugin install rpi@skills --scope local
```

| Step | Skill |
| --- | --- |
| Design and risk lanes | `rpi` (research, design discussion, outline), pstack `blast-radius` |
| Filing a PR | `file-pr` |
| Babysitting a PR | `babysit-pr`, plus `otie-babysit` for our bot and rounds |
| Comments posted for you | `leaving-pr-comments` |
| Compounding | `ce-compound` (writes to `docs/solutions/`) |
| Hard bugs | `ce-debug`, pstack `tdd` |

When an upstream skill and an `otie-*` skill disagree, the `otie-*` skill and this doc win.

## Watching staging (and prod)

Problems people hit but don't report reach us two ways (OT-049: a box stopped mid-start failed a tester's every message for a night, and only his message told us):

- **Alarms** (`infra/alarms.yaml`, ops runbook "Alerting") email the alert list within minutes, among them `people-seeing-errors` (someone got the couldn't-finish reply twice in an hour) and `stuck-turns` (a turn never finished).
- **A daily watch run** at 09:00 IST: an agent runs the `otie-watch` skill against staging, read-only. Each new problem becomes a triaged OT issue, P0 and P1 at once to Adarsh, and Adarsh gets a one-message summary on WhatsApp. It never fixes, restarts or deploys: fixes go through `otie-fix` and this pipeline like any other bug, and each one leaves the check better at catching it.

## Reporting a bug (Saad and testers)

Open an issue with the **Bug report** template. The id is the GitHub issue number: issue #23 is `OT-023`, and its branch is `fix/ot-023-slug` (Saad's PR #14 review kept its earlier OT-001 to OT-011). Give the severity, steps, expected vs actual, screenshots, device and browser, and the number type (+91, +92, +65). Use fictional names in screenshots where you can. Never paste a real person's messages, numbers or emails into an issue.

Severity: **P0** data leak, a send or payment without a yes, or a message to someone who never messaged Otie · **P1** security or privacy hole without a live exploit, or a core flow broken · **P2** wrong behaviour with a workaround · **P3** polish.

## Shipping

Server first (it runs the migrations), then the portal. The `otie-deploy` skill has the exact steps. A deploy needs Adarsh's OK, and AWS sign-in is his to approve. If something regresses, roll back to `OTIE_PREVIOUS_TAG` first and debug second.

## Compounding

Each surprise becomes the highest-leverage fix available. Types or architecture beat a lint rule, a lint rule beats a skill, and a skill beats a line of prose. Recurring lessons go in `docs/solutions/` (format in its README) so the next agent run finds them.

## CI reliability and timing (2026-11-16)

The historical timing estimates above predate the current suite. A sample of the 60 most recently
updated PR heads had 36 successful basic runs and 13 heads with all five successful full-job
statuses. Summing the latest successful job durations per head gives:

| Scope | Samples | Median | p95 |
| --- | --- | --- | --- |
| Basic (check + secrets) | 36 | 13m 34s | 25m 06s |
| Full (all five jobs) | 13 | 40m 13s | 57m 57s |
| Visual job alone | 13 | 20m 31s | 24m 07s |

These are successful execution durations reported in GitHub `local/*` status descriptions, not
end-to-end latency: installation, queueing and failed attempts are excluded. Small-sample p95
uses the nearest-rank method. Different machines and revisions are mixed; these are a baseline,
not a controlled benchmark or a promise for the expanded browser suite.

The expanded run on `fb3ce05` passed in **58m 51s** including setup: basic **11m 19s**,
visual/responsive **38m 39s**, vault **6m 58s**, evals **1m 27s**. It covers eleven browser specs
versus two previously; this is not a controlled speed comparison.

- `scripts/ci/local.sh <pr>` still gives quick feedback. `--full` is required before merging any
  change except paths entirely under `docs/` or the root `README.md`. An empty diff requires full
  validation. CI scripts, dependency/configuration changes and `AGENTS.md` are not exempt.
- `local/merge-gate` is the aggregate result. A quick code run leaves it **pending**, failures make
  it red, and only a complete successful run makes it green. Docs-only changes may pass with
  check + secrets. Before success, the runner fetches the base again and rejects a stale branch.
  Branch protection must require this context with strict up-to-date checking; changing that
  GitHub setting is a separate, explicit rollout step after this runner is available.
- Every run writes `timings.json` beside its logs: resolution/prerequisites, queue, checkout,
  installation, check steps, jobs and total elapsed time. Job totals contain their step timings;
  do not add both levels together. Timings include status-posting overhead in the total.
- The invoking runner and timing helper are copied to a temporary snapshot at startup, so edits
  in the invoking checkout cannot change a run mid-flight. The wrapper execs the snapshot; that
  same process owns cleanup, so a wrapper-only termination cannot delete a live child’s helpers.
  Re-entry also requires a temporary snapshot path, preventing cleanup of the source directory.
  CI regression tests run from the PR checkout. Rename detection is disabled for docs-only
  classification so removals are counted.
- Typecheck, test and build share one Turbo task graph so dependency builds execute once in that
  graph. Web build waits for its typecheck so Next cannot delete types while TypeScript reads them.
  Tests remain forced, with the existing concurrency limit; no affected-only selection,
  retries or isolation changes are introduced. E2E builds remain separate where environment and
  CSP requirements differ. The report measures `validation` as a group rather than claiming
  overlapping tasks have additive durations.
- Full CI assigns every Playwright spec through `scripts/ci/browser-suites.mjs`. The visual stack
  runs visual, Tasks, Family roles and responsive tests; the vault stack runs vault, portal,
  onboarding, linking, profile, week and school tests. Each spec runs in its own Playwright
  process with one browser worker, sharing the stack and build. One worker alone does not isolate
  module-level fixture IDs between files. Adding an unassigned spec fails `pnpm check:ci`, which is
  included in `pnpm check`. Week runs last with fake connector reads off, preserving its seeded
  calendar snapshots during worker sweeps. School reserves its seeded snapshot’s refresh claim
  and verifies the Refresh button records a request, keeping background completion deterministic. The standalone E2E commands retain their focused defaults.
- Screenshots beside the prototype remain review artifacts; they are not pixel-diff assertions.
  Deterministic evals are the merge gate; live-model evals still require explicit paid opt-in.

Next optimization decisions must use timing reports from representative warm and cold runs on
one runner, including failed runs, before/after correctness checks and peak memory. Measure a
fast-feedback target separately from the complete merge gate. Do not promise two-minute full
CI or add a runtime-budget failure before measuring the expanded suite.

Release assurance remains separate: production smoke checks, migration upgrades from a prior
schema with fictional existing data, real-provider checks and live-model evals. Run live or
potentially outward-facing checks only with their existing approvals and dedicated test accounts;
this policy does not schedule them or make paid calls automatically.
