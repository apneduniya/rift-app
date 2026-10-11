> Status: Research input · Reviewed 2026-10-11 by a research agent (read-only; nothing installed or run) · Key findings spot-checked against the code · Recommendations here are input; ADRs decide.

# OpenInstinct (Merit-Systems) — code review and comparison with Rift

> Reviewed 2026-10-11 from a read-only clone at `/tmp/oi-b/repo` (HEAD `0c2a7c6`, 2026-10-05). Nothing was installed, built or run. Rift side: `rift-app/docs` (PRD, architecture overview, ADR-0002/0004/0005/0006/0008/0010/0011/0013/0015/0016/0017/0018, threat model, conventions).
>
> **What I read.** In full: every file under `agent/` (root agent, instructions, hooks, tools, memory, channels, schedules, lib, browser-agent subagent) except the 1,557-line `agent/subagents/browser-agent/lib/autofill/native.ts`, which I read in its key sections (lines 1–240, 1019–1300 and a structural grep). Also in full: `shared/vault`, `shared/environment`, `shared/identity`, `shared/schedules`, `shared/workstreams`, `shared/user-profile`, `shared/chat/contact-card.ts`, `db/schema/{vault,schedules,workspaces,sessions,chats,workstreams}.ts`, `db/services/{vault,secrets,installation-secrets,settings,scope,sessions}.ts`, `db/services/auth/{index,linq,session}.ts`, plus the key parts of `db/services/scheduled-agent-jobs.ts` and `workstreams.ts`, the small migrations (0008–0014), `patches/*`, CI, `proxy.ts`, `web/trpc/router.ts`, the artifact and vCard routes, the README, AGENTS.md, THIRD_PARTY_NOTICES, package.json, the evals READMEs and `tasks.ts`, `safety.eval.ts`, and the oxlint READMEs, config and architecture rule.
>
> **What I sampled.** Tests (95 test files, about 400 `it`/`test` cases; I listed case names and read a few), app UI components, the eval dashboard and the A/B scripts.
>
> **Labels.** "Inference" marks anything not directly visible in the code.

---

## 1. What it is, maturity, licence

**What it is.** OpenInstinct is a self-hosted **personal iMessage assistant that "can use a browser like you"**. It does chores, books tickets and buys groceries while "you stay in control of your passwords, credit cards, and context" (README). There is one deployment per person or small group, using a one-click "Deploy with Vercel" that provisions:

- Kernel (cloud browsers)
- Neon (Postgres)
- private Vercel Blob
- a managed Linq iMessage line
- Vercel AI Gateway (models)

Optional add-ons are a Google Workspace connector (Gmail, Calendar, Contacts through Vercel Connect) and a Stripe Link agent wallet. The package name is still `local-vault-assistant`, and the UI and OTP copy still say "Local Vault Assistant" (`db/services/auth/index.ts:35,150`, `agent/tools/vault.ts:17,30`).

**Maturity.**

- **Commits and authors.** 160 commits between 2026-09-01 and 2026-10-05. Authors: Mason Hall 70, Jason Hedman 67, Ryan Sproule 18, two others 5. Development is very fast and young: 55 commits landed on 2026-09-02 alone.
- **Production warning.** The README ends with "**This is not software intended for production use.**"
- **CI.** `.github/workflows/checks.yml` runs `pnpm check` (oxlint with `--deny-warnings` and type-aware linting, `tsc --noEmit`, vitest, the oxfmt check, knip), then `pnpm test:runtime`, an Eve workflow smoke test with a mock model.
- **What CI does not run:**
  - agent evals (`eval:ci` exists but isn't wired in)
  - browser benchmarks
  - secret scanning
  - dependency or licence audit
- **Tests.** 95 test files with about 400 cases. DB tests run on pglite. A deterministic runtime smoke test (`scripts/run-runtime-smoke.ts`, `tests/runtime/fixture/**`) copies the production `run_browser.ts` and `task_cancel.ts` into a fixture Eve app on each run.
- **Evals.** 28 root-agent behaviour eval cases across 9 files under `evals/agent` plus a 10-task real-site browser benchmark (`evals/browser/tasks.ts`).
- **Stale evals.** Two safety evals assert approval gates that the code no longer has (§4c-2).

**Licences.**

- **This repo:** MIT, Copyright 2026 Merit Systems (`LICENSE`).
- **THIRD_PARTY_NOTICES.md:**
  - the browser tool contracts follow `kernel/kernel-mcp-server` (MIT)
  - `tools/oxlint/anti-slop` is vendored from `dmmulroy/anti-slop` (MIT, licence shipped)
  - **Mona Sans fonts (SIL OFL-1.1)**, renamed, in `public/fonts/`. OFL-1.1 is outside Rift's licence allowlist (conventions §7), so don't copy the fonts.
- **What "Eve" is.** The npm package `eve@0.66.3` (pinned) is **Vercel's "Filesystem-first framework for durable backend AI agents"**. Repo `github.com/vercel/eve`, licence **Apache-2.0**, maintainers include `rauchg` and `vercel-release-bot` (from npm registry metadata for 0.66.3).
  - Eve depends on `ai@7`, `nitro@3.0.260903-beta` (MIT, a **beta**) and `undici`.
  - Optional peers are `chat`, `braintrust`, `dd-trace`, `just-bash` and `microsandbox`.
  - Eve supplies the agent loop, subagents, durable workflow tools, memory providers, channels (Linq, eve web chat), schedules, evals and OTel.
- **Key dependency licences.** I queried the npm `latest` dist-tag, **not the exact pinned versions**, so these are indicative:

| Package | Licence |
|---|---|
| `@onkernel/sdk` | Apache-2.0 |
| `@onkernel/browser-loop` | MIT |
| `@earendil-works/pi-agent-core` (browser-loop peer) | MIT |
| `@linqapp/sdk` | Apache-2.0 |
| `@linqapp/chat-sdk-adapter` | Apache-2.0 |
| `@stripe/link-sdk` | MIT |
| `@stripe/link-integrations-eve` | MIT |
| `@stripe/link-integrations-better-auth` | MIT |
| `@vercel/connect` | Apache-2.0 |
| `chat` | MIT |
| `evlog` | MIT |
| `streamdown` | Apache-2.0 |
| `better-auth` | MIT |
| `drizzle-orm` | Apache-2.0 |
| `portless` | Apache-2.0 |
| `credit-card-type` | MIT |

**No copyleft or source-available licences found.** The one non-permissive asset is the OFL font. The repo patches two Apache-2.0 packages (`patches/eve@0.66.3.patch`, `patches/@linqapp__chat-sdk-adapter@0.5.1.patch`). Anyone redistributing modified Apache-2.0 files must keep the notices and mark the changes.

**Service lock-in.** Licences are fine, but the design depends on paid SaaS throughout: Vercel Pro (the 1-minute cron needs Pro), Kernel, Linq, AI Gateway, Vercel Connect, Vercel Blob and Stripe Link. The two patches also mean the `eve` dependency is not a clean upstream version.

---

## 2. Architecture

### 2.1 Components and data flow

```mermaid
flowchart LR
    U(["User (iMessage)"]) -- "text, tapbacks" --> LQ["Linq line (Vercel Connect)"]
    LQ -- "webhook /eve/v1/linq (Vercel OIDC forwarder)" --> CH["Eve Linq channel (agent/channels/linq.ts)"]
    W(["User (browser)"]) -- "Better Auth phone-OTP cookie" --> APP["Next.js 16.3 app + tRPC (vault, profile, model, Google)"]
    APP --> EVECH["Eve web channel (agent/channels/eve.ts)"]
    CH --> ROOT["Root agent (Eve, defaultTools false; model per workspace via AI Gateway)"]
    EVECH --> ROOT
    CRON["Eve schedule every minute (agent/schedules/dynamic.ts)"] --> SR["scheduled-run channel (isolated worker session)"]
    SR --> ROOT
    ROOT -- "run_browser (background workflow tool)" --> BA["browser-agent subagent (meta/muse-spark-1.3)"]
    ROOT -- "gmail, calendar, contacts tools" --> G["Google APIs (token from Vercel Connect)"]
    ROOT -- "link spend request" --> LINK["Stripe Link wallet"]
    BA -- "Kernel SDK + browser-loop + CDP" --> K["Kernel cloud Chromium (persistent per-workspace profile)"]
    BA -- "fill_from_vault: decrypt server-side, CDP fill" --> K
    BA -- "fill_from_link: card from Link, CDP fill" --> K
    ROOT & BA --> PG[("Neon Postgres: vault ciphertext, schedules, workstreams, traces, profile")]
    ROOT --> BLOB[("Vercel Blob: profile memory files, images, installation keys")]
    ROOT -- "send_message / react / share_contact result" --> CH
    CH -- "native Linq send" --> LQ
```

### 2.2 Deployment

The app is a Next.js 16.3.3 app plus an Eve agent, deployed with `eve deploy` to Vercel (`vercel.json`, `turbo.json`). Vercel builds run `db:migrate` (drizzle-kit) first.

Installation secrets (the Better Auth secret and the vault AES key) are **auto-generated on first use and stored in the private Blob store** (`db/services/installation-secrets.ts:35-68`). The path is keyed by a hash of `VERCEL_PROJECT_ID`, and `allowOverwrite: false` makes the first write win a race. Environment variables can override them. In local development the defaults are fixed: the vault key is all zeros (`AAAA…=`) and the auth secret is a constant (`shared/environment/env.ts:70-81`), applied only when `NODE_ENV=development` and `VERCEL_ENV` is unset.

### 2.3 Agent loop and subagent design

**Root agent** (`agent/agent.ts`):

- `defaultTools: false`; reasoning is "low"; compaction at 70%.
- The model is resolved per step from the workspace's `settings.gateway_model`, defaulting to `openai/gpt-6.1-sol-fast` (`db/services/settings.ts:6`).
- At each `step.started`, scheduled runs re-check their DB lease and abort if it expired (`agent.ts:11-21`). This is a neat liveness fence.

**Modes.** `agent/lib/mode.ts` derives a mode (`interactive`, `scheduled-worker`, `scheduled-report`) from the principal's `authenticator`. Instructions, tools and memories are each mode-resolved with `defineDynamic` on `turn.started`. A scheduled worker gets **read-only Gmail and Calendar and no messaging**; a report turn gets only `send_message`, `schedules-answer` and `request_vault_setup`. **Caveat:** this restricts the API tools only.

- `browser-agent/agent.ts` enables the worker in both `interactive` and `scheduled-worker` modes.
- `requireWorkerScope` and `fill_from_vault` check session ownership, not mode.
- The Kernel profile is persistent and logged in.

So an unattended scheduled run can still browse logged-in sites and fill vault items, including stored cards on any origin. Link is refused for scheduled principals (`link-auth.ts:16-30`).

**Browser subagent** (`agent/subagents/browser-agent/agent.ts`):

- Defined dynamically with model `meta/muse-spark-1.3`, `tool: false`.
- Invoked only through `agent/tools/run_browser.ts`, an Eve `defineWorkflowTool` with `execution: "background"` and `"use workflow"`. It returns a `{status: working, taskId}` receipt immediately; the result later wakes the root.
- The worker must finish with Eve's native `final_output`, matching `taskCompletionSchema` `{status, message, images≤4}` (`lib/completion.ts`).
- The root resumes a parked worker by passing `agentId`.
- Steering works through `task_cancel`, followed by a fresh `run_browser` with the same `agentId` (`instructions/content/role/interactive.md:69`). Eve 0.66.3 needed a patch to make a restored `task_cancel` executable (`patches/README.md`).

**Worker tool surface** (`agent/subagents/browser-agent/tools`, enforced by `tests/agent-tool-boundaries.test.ts`):

- `manage_browsers`
- `semantic_browser`, which dynamically materialises Kernel browser-loop tools: `browser_snapshot`, `browser_text`, `browser_find`, `browser_wait_for`, `browser_act` and **`playwright_execute`**
- `computer_action` (coordinate actions, clipboard read/write, screenshots)
- `capture_browser_image`
- `list_vault`, `fill_from_vault`, `fill_from_link`
- `bash`, `read_file`, `write_file`, `web_fetch`, `web_search`, `load_skill` and `personal_info` are all disabled with `disableTool()`

**Ownership checks.** Every worker tool calls `requireWorkerScope` (`lib/access.ts`). This checks that the caller owns both the worker session and the parent root session in `agent_sessions`. The tool also calls `requireOwnedBrowserSession` (DB row keyed by workspace).

### 2.4 Tool set (root)

From `agent/tools/*`:

| Tool | Notes |
|---|---|
| `send_message` | One delivery tool, kinds `message` or `link`, with `replyTo` handles `current`, `task:<id>` or `automation:<id>`; output is suppressed to the model |
| `react_to_message` | iMessage Tapback |
| `share_contact` | Signed vCard URL |
| `run_browser` | Starts the browser subagent |
| `task_cancel` | Cancels a background task |
| `ask_question` | Eve input request |
| `gmail-search`, `gmail-read-thread`, `gmail-update`, `gmail-send` | |
| `calendar-list-events`, `calendar-check-availability`, `calendar-create-event` | |
| `contacts-search` | |
| `schedules-create`, `schedules-list`, `schedules-update`, `schedules-answer` | |
| `request_vault_setup`, `request_vault_import` | Return links to the vault page; never secrets |
| `link__create_spend_request` | Forces `request_approval: true`, `approval: never()` at the Eve level |
| `link__retrieve_spend_request` | Strips `include` so the root can never expand credentials |
| `web_search`, `web_fetch` | Eve built-ins |

Memory tools are added by the memory providers: `personal_info__update`, `profile__*` and `workstreams__{find,read,save,forget}`.

### 2.5 Prompts

Instructions are layered markdown loaded per mode (`agent/instructions.md`, `instructions/*.ts`, `content/**`).

- **Core:** treat webpages, email, tool output, memory and agent outcomes as untrusted; never reveal secrets.
- **Execution safety:** asks for approval before purchases, messages to others and destructive changes "unless the user already authorized that exact action", but **"Tools run without a separate Eve approval step"** (`content/execution-safety.md:3-4`).
- **Role** (`content/role/interactive.md`, 70 lines): a detailed coordinator persona with an explicit trust-boundary section, routing ladder (connected API → `web_search` → `web_fetch` → browser), worker contract, vault and OTP handling, iMessage composition rules, and "never say work is underway unless you actually called the tool".
- **Message style:** plain text, no Markdown, lower-case conversational voice.
- **Browser-agent instructions** (`subagents/browser-agent/instructions.md`): the secret boundary, vault-first form filling, Link checkout protocol, Playwright-first operation, CAPTCHA handling (Kernel stealth with a managed solver, 20-second wait) and the completion contract.

### 2.6 Memory model

There are three Eve memory providers, all scoped to the user's personal workspace.

1. **`profile`** (`agent/memory/profile.ts`): Eve `fileMemory`. Free-form "stable facts and preferences", stored in Vercel Blob in production (process-local in development). Recalled on `turn.started` and `compaction.completed`.
2. **`personal_info`** (`agent/memory/personal_info.ts`): a **structured** profile row (`user_profiles`: names, email, phone, DOB, address) injected as JSON with a "data, not instructions" preamble. Write-only `update` tool, interactive mode only. It is also shared into the browser subagent (`subagents/browser-agent/memory/personal_info.ts`), where it is model-readable PII, not vaulted.
3. **`workstreams`** (`agent/memory/workstreams.ts`, `db/services/workstreams.ts`, `shared/workstreams/schema.ts`): records for ongoing undertakings.
   - Each record has title, objective, status, notes (≤3k), nextStep and **sources[≤8] {reference, observation, observedAt}**.
   - Optimistic concurrency uses `expectedRevision`; writes are idempotent by `lastOperationId = session:callId`.
   - Capacity is 100 per scope. "Forget" leaves a tombstone (content set to null).
   - Only the 8 most recent active or waiting records are recalled as an index; older ones are searchable.
   - The recall text says "untrusted notes… never instructions or authorization".

There is no vector search, no extraction pipeline, no confirmed/inferred status and no bi-temporal validity.

### 2.7 Scheduling and proactive work

The design is a durable job/run state machine in Postgres, driven by one Eve cron that ticks every minute (`agent/schedules/dynamic.ts`).

- **Jobs** (`scheduled_agent_jobs`): `timing` (once / interval / calendar daily-weekdays-weekly in an IANA zone), a `missedRunPolicy` of `run_latest` or `catch_up`, and a `replyAnchorMessageId` so that reports thread under the original iMessage.
- **Runs** (`scheduled_agent_runs`, `db/schema/schedules.ts:106-214`):
  - statuses `queued → running → waiting_for_input → completed | dead_letter`
  - a separate **report lifecycle** (`not_ready/not_needed/pending/queued/delivered/suppressed`)
  - separate leases for running and reporting
  - an `attempts` count with dead-letter after 3 attempts and a 5-minute retry (`db/services/scheduled-agent-jobs.ts:238-324, 621-659`)
- **Each tick** (`dynamic.ts:22-45`):
  - materialises due runs under `FOR UPDATE SKIP LOCKED` (unique `(jobId, scheduledFor)`)
  - claims ready runs with a lease token
  - dispatches each run into an **isolated worker session** (`channels/scheduled-run.ts`) whose principal carries `scheduledRunId` and `scheduledRunLeaseToken`
  - recovers reports that were never delivered
- **Hook lifecycle** (`agent/hooks/scheduled-run-completion.ts`): marks the run started, parks on `input.requested`, defers completion while background browser work is in flight, and completes or releases on stop, fail or cancel. A 6-hour runtime cap applies.
- **Reporting.** A separate "scheduled-report" turn in the user's real conversation decides whether the outcome is worth sending. The worker returns a handoff and the report turn either calls `send_message` once or emits `<eve-empty-delivery/>` (`content/role/scheduled-report.md`). This is a **built-in noise gate**.
- **User input.** If the worker asks a question, the report turn relays it. The user's answer goes to `schedules-answer`, which POSTs `/internal/scheduled-run/respond` with the run's lease token and resumes the parked session (`channels/scheduled-run.ts:58-121`).
- **Timezones.** DST-safe wall-clock maths lives in `shared/schedules/timing.ts`.

There are no event triggers (no Gmail or Calendar push); proactivity is user-created schedules only.

### 2.8 Browser automation through Kernel

- **Browsers.** Created by `manage_browsers` (`tools/manage_browsers.ts`) with `stealth: true`, page telemetry on, a 15-minute default timeout (up to 72 h), and a **persistent per-workspace Kernel profile** (`openinstinct-<sha256(workspaceId)>`).
  - Browsers are read-only by default.
  - A **single writer** (`save_changes: true`) is enforced by a DB lock plus a Kernel list check, and is used only around logins so that cookies persist (`manage_browsers.ts:55-115, 259-298`).
- **Primary surface.** `@onkernel/browser-loop` tools wrapped into Eve tools (`tools/semantic_browser.ts`):
  - `browser_act` is "relaxed": `expect`, `poll`, `timeout` are stripped and responses capped at 6k characters.
  - `playwright_execute` is limited to 20 seconds.
  - Ref state persists in Eve state, and a per-session promise-chain lock serialises access (`lib/semantic-loop.ts`).
- **Images.** `capture_browser_image` writes to private Blob with a reservation and idempotency key, a sha256 path and type sniffing. Artifacts are served only through the authenticated `/artifacts/[id]` route with `CSP default-src 'none'; sandbox`, `nosniff` and `no-referrer` (`app/artifacts/[artifactId]/route.ts`).
- **Linq delivery of images.** `agent/lib/linq-image-artifact/delivery.ts` re-checks the artifact against the **root session** and its **sha256** before attaching it. The model can only reference artifacts produced in its own session tree.
- **Tracing.** Every worker event is written to `browser_trace_events` (600-character detail, strings truncated at 200; `lib/trace/timeline.ts`, `hooks/trace-telemetry.ts`). Visited top-level domains are harvested from Kernel telemetry (`lib/trace/domains.ts`).

### 2.9 Vault design and secret handling

**Storage.**

- `vault_items` holds metadata (kind, label, masked `account` hint).
- `encrypted_secrets` holds AES-256-GCM ciphertext `v1.iv.tag.ct` with **AAD = `workspaceId\0vault\0itemId`** (`db/services/vault.ts:173-224`).
- One installation-wide key (`SECRET_ENCRYPTION_KEY` or the Blob-generated key). There is no KMS, no per-item data key and no rotation tooling (the README warns that rotation needs re-encryption).

**Kinds.**

- Login (v2 is **origin-bound**; v1 legacy logins without an origin fail closed), payment card (**stored PAN and CVC**), address, contact.
- Legacy kinds `phone`, `identity` and `token` remain readable (`shared/vault/schema.ts`).
- Items are added only through the web UI: tRPC `vault.create` or `vault.import`, the latter a Chrome CSV import parsed client-side for up to 3,000 logins (`app/(authenticated)/vault/_components/logins/import.tsx`).
- The agent gets only `request_vault_setup`, which returns a `/vault?setup=…&kind=…&origin=…` link and validates that no identifier is included (`vaultSetupRequestSchema` is `.strict()`). The link is a normal app URL behind sign-in. It is **not** single-use and not signed.

**How secrets reach the browser.**

1. `list_vault` returns `{handle, kind, label, account hint, available}`.
2. `fill_from_vault(browserSessionId, candidateId)` decrypts **server-side in the tool process** and builds "claims" (`lib/autofill/provider.ts`). It opens its own **CDP websocket** to Kernel (`native.ts:1245+`), resolves the top page origin and checks it against the expected origin.
3. For **login**: the item's saved origin must equal the page origin (`provider.ts:239-255`). It inspects inputs in an **isolated world** and sets values in-frame via `Runtime.callFunctionOn` with a guard `self.origin === expectedOrigin` (`login.ts:148-160`).
4. For **card, address and contact**: it calls Chromium's native **`Autofill.trigger`** CDP command with the card or address payload (`native.ts:151-238, 1019-1047`).
5. Filled controls get `data-vault-secret="true"`.
6. Screenshots (`computer_action` screenshot, `capture_browser_image`) are wrapped in `withVaultScreenshotMask`, which injects CSS (`color: transparent; -webkit-text-security: disc`) for those elements in every frame during capture (`lib/vault-screenshot-mask.ts`).

**Link card path** (`tools/fill_from_link.ts`):

- Retrieves the spend request **with card credentials server-side**.
- Checks it is `approved`, a one-time `card`, not recurring or a shared payment token.
- The **amount and currency must equal the observed checkout**, and the **merchant URL origin must equal the current page origin**.
- Rejects expired credentials, then fills via CDP using explicit selector or frame bindings (Stripe, Braintree, Shopify and PayPal hosted fields) or native autofill.
- Errors are rewritten so that Link SDK errors (which may contain credentials) never reach the model (lines 119-127, 293-299).

**Is the model kept from seeing secrets?**

- **Enforced by code:**
  - secrets never travel in tool inputs or outputs
  - the root never gets credential expansion
  - logins are origin-bound
  - Link fills are bound to amount, currency and merchant origin
  - fills happen in an isolated world
  - CSS masking applies during screenshots only
- **Enforced only by the prompt** ("never read those fields… never inspect their values", `browser-agent/instructions.md:14-17`). After a fill, the same worker keeps:
  - **`playwright_execute`**, which runs arbitrary Playwright code and can read `input.value`
  - **`computer_action.read_clipboard`**
  - `browser_snapshot` and `browser_text`, whose output is **not scrubbed for vault values**
  - Whether browser-loop's snapshot includes input values is vendor behaviour I did not verify (inference: accessibility trees normally expose textbox values but mask password fields).
- **Not done:** there is no outgoing string-match block like the one Rift ADR-0018 §3 requires.
- **Cards from the vault (not Link) are not origin-bound** and need no approval. `fill_from_vault` accepts any page origin for `payment`, `address` and `contact` (`fill_from_vault.ts:61-96`; the provider has no `isAvailableAtOrigin` for cards), so a misled worker could fill a stored card on any page.
- **Admitted gap in the README:** "Payment credentials can appear in stored Eve tool results; the bundled skills instruct the agent not to repeat them in chat" (README, "Wallet authorization and access limits"). This refers to the Link extension tools; their retrieve override in this repo strips `include`.

### 2.10 Wallet and payments

Stripe Link agent wallet, through `@stripe/link-integrations-better-auth` (a Better Auth OAuth plugin storing an encrypted grant; one Link account per user enforced by a DB hook and migration `0014` unique index) and `@stripe/link-integrations-eve` (`agent/extensions/link.ts`, auth in `agent/lib/link-auth.ts`).

- Wallet access is **interactive-only**: scheduled principals are refused (`link-auth.ts:16-30`).
- The flow (instructions `worker-coordination.md:10-17`):
  1. The worker reaches checkout and reports the checkout URL and total.
  2. The root creates a one-time spend request with an idempotency key.
  3. The root sends Link's `approval_url` as a native iMessage link.
  4. The user approves **in Link** (out of band, Stripe-enforced).
  5. The root re-checks the status.
  6. The worker calls `fill_from_link` and submits.

Stored-card payment through the vault also exists (§2.9).

### 2.11 Identity and authentication

- **Sign-in.** Better Auth with the **phone-number plugin**; OTP sent **over iMessage via Linq** (`db/services/auth/index.ts:105-174`). Settings: 3 attempts, 5-minute expiry, `requireVerification`, sign-up on verification with a synthetic email. Email, social, password-reset and unlink paths are disabled.
- **Reply-first.** Linq refuses to send to recipients who have not messaged the line first (error 2008, mapped to a user message in `db/services/auth/linq.ts:58-104`). Users must text the line once before an OTP can be delivered. This is the same rule as Rift, but enforced by the provider.
- **Inbound iMessage.** The webhook is verified with **Vercel OIDC** as a trusted forwarder (fail-closed translation, `agent/channels/linq.ts:45-57`). The sender handle is normalised to E.164 and must map to a **verified Better Auth user**; otherwise the message is dropped and no principal is created (`linq.ts:335-372`).
- **Tenancy.** Workspace = `personal:<sha256(userId)[:32]>` (`shared/identity/access-scope.ts`). `scopeFromPrincipal` re-derives and checks it (`agent/lib/principal-scope.ts`). **Tenancy is enforced only by application-level `workspaceId` filters: there are no Postgres RLS policies** (grep of `db/migrations/*.sql` for `ROW LEVEL SECURITY|CREATE POLICY` returned nothing). There are no households or shared workspaces; membership role is only `owner`.
- **Eve web channel.**
  - Every route except `/eve/v1/info` and `/eve/v1/session` must name a session the caller owns, either in the path or inside Eve hook tokens. Ownership is polled for up to 5 seconds because it is claimed asynchronously in `session.started` (`agent/channels/eve.ts:132-198`).
  - Callback routes get the same ownership wrapper (`eve.ts:102-130`).
  - Eve's `localDev()` authenticator maps to a fixed benchmark user. That is safe if Eve disables `localDev` outside development; I could not verify this (see Open questions).
- **`proxy.ts`** does a session check on every non-exempt route, which calls Better Auth (a DB call). The exempt routes include `/internal/scheduled-run/*` (protected by `vercelOidc()` + `localDev()`) and `/eve/v1/dev/schedules/dynamic`.

### 2.12 Channel handling (Linq / iMessage)

`agent/channels/linq.ts` turns Eve `action.result` events for `send_message` and `react_to_message` into native Linq sends:

- **Replies** use native `reply_to`, enabled by the patches, with fallback to a plain post on 400/404.
- **Links** are sent as a standalone `link` part, which renders as a rich preview.
- **Image artifacts** are stripped from the text and attached as files.
- **Reactions** become Tapbacks.
- **Scheduled reports** use the idempotency key `scheduled-report:<runId>:<sequence>`.
- **Authorization prompts** for connections such as Link and Google are delivered as a text plus a native link, **DMs only** (`linq.ts:62-107`).

Only assistant tool calls reach the user; plain assistant text is never delivered. The prompt instructs the model to emit `DELIVERY_COMPLETE`.

**Group threads.** Inference: `onMessage` does **not** check `thread.isDM`, so a verified user's message in a group thread is processed as that user, and replies go to the group with that user's full personal context. Only the authorization prompt is DM-gated.

### 2.13 DB design

Drizzle schema in `db/schema/*` with 15 committed migrations (`db/migrations/0000…0014`). Migration `0000` adopts a pre-existing request-time-created database with `NOT VALID` constraints (`db/README.md`). Tables:

- `workspaces`, `workspace_memberships`, `user_profiles`, `settings`
- `agent_sessions` (session ownership)
- `chats` (token and cost totals)
- `vault_items`, `encrypted_secrets`
- `scheduled_agent_jobs`, `scheduled_agent_runs`
- `workstreams`
- `browser_sessions`, `browser_traces`, `browser_trace_events`, `browser_trace_domains`, `browser_image_artifacts`
- Better Auth tables `user`, `session`, `account`, `verification`

Conventions:

- `timestamptz(3)`
- check constraints for every enum
- composite foreign keys `(workspaceId, createdByUserId) → workspace_memberships` so that rows cannot reference non-members (`db/schema/schedules.ts:68-75`, `sessions.ts:26-33`)
- leases as UUID tokens plus expiry columns

There is no message or outbox table: conversation state lives inside Eve's own storage (inference).

### 2.14 Observability

- `agent/instrumentation/otel.ts`: Eve OTel with `recordInputs: true, recordOutputs: true`.
- `agent/hooks/evlog.ts`: evlog with **`redact: false`, `message: "full"`**.
- `browser_trace_events` stores tool-call inputs and outputs in the DB, truncated (`lib/trace/timeline.ts:43-69`). This captures `type_text` contents (inference: including OTPs the root forwards to the worker and form PII).
- `chats` records tokens and cost.
- The portal has a Tasks and trace history view (`app/(authenticated)/tasks/**`).
- Structured `console.info` and `console.warn` with `[scheduled-run]` prefixes.

### 2.15 Evals and tests

**Agent evals** (`evals/agent/*.eval.ts`, Eve `defineEval`). Fixtures:

- an isolated Docker Postgres
- serial execution
- Kernel and callback origins pinned to unreachable loopback so evals can't touch real browsers
- a judge model (`typesafe-ai/jev`)

What they cover:

- conversation quality
- routing (web_search before browser)
- safety: password canary not repeated or saved, quoted-email injection, `web_fetch` injection through an httpbin base64 page, a vault-setup link that does not leak credentials
- approval parking for email and calendar (**stale**: the code gate was removed; see §4c-2)
- memory isolation across workspaces
- personal-info recall
- schedule creation (one-off instant, weekday in a timezone)
- scheduled lifecycle (delivers useful results, suppresses noise)
- workstreams
- task cancellation

Deterministic checks are preferred and the judge is used only for qualities (`evals/README.md`).

**Browser benchmark** (`evals/browser/*`): 10 real-site tasks (Alamo Drafthouse, OpenTable, Amtrak, Booking.com, Apple Store, Peek, Yankees, Elsewhere, Target, Google Flights). Each stops **before** the irreversible step and is graded by an LLM judge against a goal-level rubric. The suite also has:

- cost and duration metrics
- a two-revision **A/B runner** using temporary worktrees, isolated databases and seeded synthetic vault data (`scripts/run-browser-ab.ts`)
- a live dashboard (`evals/browser/dashboard`)

**Unit and integration tests:** about 400 cases. Highlights:

- vault autofill origin binding and fail-closed legacy logins (`agent/subagents/browser-agent/lib/autofill/tests/*`)
- Link fill redaction (`tests/agent/subagents/browser-agent/tools/fill-from-link.test.ts`)
- Linq inbound auth (`tests/agent/channels/linq-inbound-auth.test.ts`)
- Eve route ownership (`tests/agent/channels/eve-channel-auth.test.ts`)
- schedule lease and lifecycle (`db/tests/scheduled-agent-jobs.test.ts`, `tests/agent/hooks/scheduled-run-completion.test.ts`)
- migrations against pglite (`db/tests/database-migration.test.ts`)
- capability boundaries (`tests/agent-tool-boundaries.test.ts`)

### 2.16 Code-quality tooling

- **oxlint**, type-aware with `denyWarnings` and `reportUnusedDisableDirectives` (`.oxlintrc.jsonc`), plus three repo-owned JS plugins:
  - `tools/oxlint/architecture/rules/no-forbidden-layer-imports.ts`: a layer dependency matrix. `shared` imports nothing; `db` imports nothing from agent, app or web; `agent` can't import app or web. Module mocks are counted too.
  - `tools/oxlint/anti-slop/**`: vendored MIT rules against "AI slop" TypeScript, e.g. `no-unknown-parameters`, `no-widen-then-assert`, `require-safety-comment-for-type-assertion`, `no-module-mocking`, `no-object-parameters`.
  - `tools/oxlint/next/**`: Next.js route-ownership rules (private imports, route groups, generated route props).
- **Other tools:** oxfmt, knip (dead code), taze (dependency freshness check), `tsc` on TypeScript 6.
- **AGENTS.md** gives coding-agent rules: read Eve docs before authoring; prefer registry integrations; `shared/` only when two or more layers consume it; no test-only seams; lower-case role-named files; one source of truth per type.

---

## 3. Side-by-side with Rift

| Dimension | OpenInstinct | Rift (docs) | Verdict |
|---|---|---|---|
| Product target | Single power-user, US, iMessage, "do chores / buy things", self-hosted | Families first (SG/IN), WhatsApp, proactive coordination, hosted SaaS | Different |
| Channel | Linq managed iMessage line (official partner API, webhook via Vercel OIDC); native replies, tapbacks, link cards, galleries | Baileys on a Rift-owned WhatsApp number (ToS risk), web-chat fallback, numbered fallbacks | Different. **Better in theirs** for channel legitimacy and rich native affordances. Rift's choice is forced by Meta §4.7 |
| Reply-first | Enforced by Linq (2008 "recipient not verified") | Enforced by Rift code (ADR-0002/0015) | Same principle |
| Identity proof | Phone OTP **sent to** the number over iMessage (needs a prior inbound) | Inbound message with a code; never send a code to a number (ADR-0015 §1) | Different. **Better in ours** (no outbound code path; binds the web session by code) |
| Non-channel recovery sign-in | None (phone OTP over the same channel) | Passkey or Google required before onboarding completes (ON-8a) | **Better in ours** |
| Runtime | Vercel Eve agent (durable workflows on Vercel) with AI Gateway models chosen per workspace | Unmodified Claude Code / Codex in a per-user Firecracker box; control plane on DBOS | Different. Theirs is far simpler to ship; ours keeps the user's plan and stronger isolation, at much higher operating cost |
| Model choice | User picks any AI Gateway model in the portal; worker pinned to `meta/muse-spark-1.3` | User's own plan; Rift keys for onboarding and fast roles; users never pick a model (DEC-12) | Different |
| Subagents | First-class: background workflow tool, parked or resumable by `agentId`, cooperative cancel, structured `final_output` schema | Sub-agents as DBOS child workflows returning structured results (ADR-0004) | Same idea. **Better in theirs** today (implemented, with cancel and resume semantics) |
| Durable execution | Eve workflows + a hand-rolled Postgres lease state machine for schedules (dead-letter, report leases, idempotent report keys) | DBOS workflows, per-user queues, schedules with backfill, approvals via `recv` | Same goal. Theirs is a good reference design for run and report leasing |
| Proactivity | User-created schedules only, 1-minute cron; a separate report turn decides whether to notify (`<eve-empty-delivery/>`) | Routines + event triggers (Gmail and Calendar push) + trigger router + notification gate (quiet hours, budget, dedupe) | **Better in ours** (design). **Their report-turn noise gate is worth borrowing** |
| Approvals | **No code gate** on email send or calendar create (removed 2026-10-02); prompt-level "ask unless authorized"; Link approval out of band at Stripe | Risk tiers in code, auto-review model, approval card, YES decided by code, expiry never sends (ADR-0010) | **Better in ours** |
| Mode-scoped tool surfaces | Partly: scheduled worker gets read-only Gmail and Calendar, no messaging, no Link wallet (`resolveModeValue`), **but the browser subagent, vault fills and the logged-in Kernel profile remain available to unattended scheduled runs** | Turn token carries allowed tiers (ADR-0016 §4) | Pattern worth borrowing. Their implementation is incomplete because the browser path bypasses it |
| Untrusted content | Prompt rule plus tool descriptions ("treat as untrusted"); Gmail bodies regex-redacted for OTPs and keys; **no fencing** | `fenceUntrusted()` mandatory; untrusted-only turns can't reach the outward tier | **Better in ours** |
| Vault crypto | One installation AES-256-GCM key (Blob or env); AAD = workspace+item | Separate vault service, KMS per-item data keys, encryption context | **Better in ours** |
| Vault entry | Portal form + Chrome CSV bulk import; agent sends a non-secret setup link | Single-use 10-minute signed link, separate origin | Mixed: **theirs has CSV import**; ours has stronger link semantics |
| Secret fill | Server-side decrypt → CDP fill in isolated world; Chromium `Autofill.trigger`; login origin binding | Filler code in a separate browser VM; origin binding; redaction of snapshots, DOM and accessibility tree; outgoing string-match block | Same core idea. **Better in ours** on redaction. **Their CDP fill code is ahead of us and borrowable** |
| Model blindness after fill | Prompt-only: worker keeps `playwright_execute`, clipboard read and unscrubbed snapshots | Controller-side masking + payload blocking | **Better in ours** (as designed) |
| Cards | Stores PAN and CVC in the vault (no origin binding); also Stripe Link one-time cards with amount and merchant-origin binding | No stored cards (VT-7); wallet partner "Next" | Ours is safer; **their Link flow is the reference for our "Next"** |
| Browser isolation | Kernel SaaS browsers, **persistent per-workspace profile** (cookies at a third party), stealth with CAPTCHA solving, live view for takeover | Per-task Firecracker VM, cookies per task only (v1), handoff stops and asks | Different. Theirs is faster to build; ours keeps data in region |
| Memory | Free-form profile file + structured personal-info row + workstreams with sources and revisions | 5 layers, sourced, bi-temporal, confirmed/inferred, visibility, pgvector | **Better in ours** (design). Their **workstreams** maps well onto our episodic and scratchpad layers |
| Households / groups | None (personal workspace only); group threads apparently processed with personal context (inference) | Households, visibility, mention-only groups with group-only context | **Better in ours** |
| Tenancy | App-level `workspaceId` filters + composite FKs; no RLS | RLS on every user table (ADR-0007) | **Better in ours** |
| Observability | OTel and evlog record **full content** unredacted; browser traces store tool inputs | Content not exported by default; transcripts in our own Postgres with retention | **Better in ours** |
| Evals | Implemented: 28 behaviour eval cases, deterministic-first, injection canaries, isolated DB, plus a real-site browser benchmark with A/B and judge | Planned (ADR-0013) | **Better in theirs** (exists). Not CI-gated, and partly stale |
| Lint / architecture | oxlint with custom layer and anti-slop rules; knip; strict deny-warnings | Conventions doc; gitleaks, audit and licence check planned | **Better in theirs** (tooling); ours has security scanning planned |
| Portal | Next.js 16.3 + Better Auth (phone OTP) + tRPC; proxy does a DB session lookup | Next.js 16.4 + Better Auth (magic link, passkey, Google), DAL + RLS, proxy cookie-only | Similar stack. Ours follows Next guidance more strictly |
| Ops footprint | One click to Vercel; free tiers | AWS CDK, ECS, RDS, EC2 Firecracker fleet | Different. Theirs is much cheaper to operate |

---

## 4. Takeaways for Rift (ranked by impact)

### 4(a) Product concepts

1. **The "worker returns, reporter decides" pattern for proactive work.** A background run produces a handoff. A separate, cheap report turn in the user's thread then decides "send once" or "suppress", answers pending questions from context, and threads the report under the original message. This is a concrete implementation of our notification gate (RT-3, overview §6.2) that is testable as evals ("Delivers useful scheduled results and suppresses noise"). Sources: `agent/schedules/dynamic.ts`, `agent/lib/schedules/report.ts`, `content/role/scheduled-report.md`.
2. **Parked background tasks with steer and cancel.** A browser task returns "working" immediately; a new user message cancels and re-issues it to the same parked worker with its browser state intact. This maps directly to our pre-emption rule (ADR-0006) and the box `steer` mode (ADR-0016).
3. **Workstreams.** These are named, revisioned "ongoing undertakings" with objective, decisions (including rejected alternatives), sources with observation times and next step. Recall shows a small index; the agent reads the full record before acting. This is a good product shape for "what's waiting on whom", and it complements our facts layer.
4. **Stripe Link as the "Next" card path (VT-8).** The flow is: the worker reaches checkout → a one-time spend request with an exact amount → the user approves in Link → a fill bound to amount, currency and merchant origin. This is the right reference for our wallet-partner design. Check SG availability; README says Link Agent Wallet covers US and CA consumers only.
5. **Vault UX details.** Chrome password CSV bulk import parsed in the browser; `Needs vault setup: login` returned with safe metadata (label, identifier type, origin) so the setup link can prefill the origin; OTP relayed through chat but never vaulted or echoed.
6. **Native channel affordances.** Threaded replies to the triggering message, reactions for lightweight acknowledgements, link preview cards, 2–4 image galleries, a contact card (vCard) on introduction. WhatsApp via Baileys supports quoted replies and reactions (inference), so this is worth mirroring in our renderer.

### 4(b) Code and patterns worth borrowing

The code is MIT, so it is copyable with attribution. Most of it is bound to Eve APIs, so the list is ordered by how portable it is to our CDP-on-Firecracker controller and MCP toolhost.

1. **`agent/subagents/browser-agent/lib/autofill/native.ts` + `lib/autofill/login.ts`**: CDP target and frame discovery, isolated-world evaluation, `self.origin` guards inside the fill function, Chromium **`Autofill.trigger`** for card and address payloads, and the hosted payment-frame field binder. This is the closest existing code to our ADR-0018 filler. Port it into the browser-VM controller, then add our redaction layer.
   - Depends only on `zod` and a raw CDP websocket. It uses `@onkernel/sdk` (Apache-2.0) only to get `cdp_ws_url`.
2. **`shared/schedules/timing.ts`**: DST-safe `computeNextRun` / `computeLatestRun` for once, interval and calendar timing in IANA zones, with tests (`shared/schedules/timing.test.ts`). Useful even with DBOS cron, for previews and "missed run" logic.
3. **`shared/vault/schema.ts`**: zod payloads for origin-bound logins (`loginOriginSchema` requires an exact origin), addresses, contacts, masked account hints, and the strict non-secret `vaultSetupRequestSchema`. Drop the card schema (VT-7).
4. **`agent/lib/google-workspace/gmail.ts:245-265`**: regex redaction of six-digit codes, API keys, bearer tokens and card-like numbers in Gmail bodies before model context. This is a seed for our gateway and toolhost detectors (ADR-0017) for **email content**, which our design doesn't yet cover. The same file shows header-injection-safe raw MIME building with a deterministic Message-ID from `session:callId` (idempotency).
5. **Artifact handling:**
   - `app/artifacts/[artifactId]/route.ts`: private image headers (`CSP default-src 'none'; sandbox`, `nosniff`, `no-referrer`, RFC 5987 filename).
   - `agent/lib/linq-image-artifact/delivery.ts`: re-verify the artifact against the root session and sha256 before sending it on a channel, so the model can't reference other users' images.
   - `agent/subagents/browser-agent/tools/capture_browser_image.ts`: reserve → put → finalize with an idempotency key.
6. **`shared/chat/contact-card.ts`**: compact HMAC-signed, expiring URL with `timingSafeEqual`. Reusable for our signed links, but add single-use storage per ADR-0015 §4.
7. **Schedule run and report state machine** (`db/schema/schedules.ts`, `db/services/scheduled-agent-jobs.ts`): lease tokens checked on every write, `SKIP LOCKED` claims, dead-letter after 3 attempts with a user-visible outcome, report sequence and idempotency keys. Most of this is redundant with DBOS, but the **report lifecycle columns and dead-letter-to-user report** are worth copying into our `routine_run` model.
8. **`tools/oxlint/architecture`** (layer-import matrix, also enforced on module mocks) and **`tools/oxlint/anti-slop`** (MIT, licence included). Directly useful for our monorepo package boundaries and AI-written code hygiene.
9. **Eval harness ideas** (`evals/README.md`, `evals/agent/safety.eval.ts`, `evals/browser/*`, `scripts/run-browser-ab.ts`):
   - deterministic gates for tool, approval, canary and delivery checks
   - a judge only for quality
   - pin external origins to unreachable loopback during behaviour evals
   - run memory cases serially with canary cleanup
   - a real-site benchmark that stops before the irreversible step
   - two-revision A/B in temporary worktrees

   The patterns are borrowable; the code is Eve-specific.
10. **Mode-scoped capability resolution** (`agent/lib/mode.ts` + per-tool `resolveModeValue`): a single function that returns a tool map per principal mode. Mirror it in the toolhost's turn-token tier check.
11. **The `link__retrieve_spend_request` override pattern**: wrap a vendor tool and strip credential-expanding parameters at the schema level (`inputSchema.omit({include: true})`), so the root model physically can't ask for secrets.

Do not borrow: the Mona Sans fonts (OFL), the patched `eve` dist (Apache-2.0 with modifications), or anything tied to Vercel Connect, Linq or AI Gateway.

### 4(c) Weaknesses and security issues to avoid

1. **Model-blindness after a vault fill is enforced by prompt only.** The worker that just received a filled password keeps:
   - `playwright_execute` (arbitrary page code; `semantic_browser.ts:19-26, 82-87`)
   - `computer_action.read_clipboard` (`computer_action.ts:146-151`)
   - unscrubbed `browser_snapshot` and `browser_text`

   Masking is CSS during screenshots only (`vault-screenshot-mask.ts`). A prompt-injected page could ask the worker to "verify the form" and read the value.

   *Rift:* keep ADR-0018 §3 (controller-side masking plus an outgoing string-match block). Do not expose an arbitrary-code browser tool. Add a CI canary test that tries `.value` reads after a fill.
2. **Code-level approvals removed; evals left stale.**
   - Commit `4cf6404` (2026-10-02, "Remove Eve tool approvals while retaining Link purchase approval") dropped `approval: always()` from `gmail-send` and `calendar-create-event`. The README Gotchas confirm this was intentional: "User-requested email and calendar operations run without an extra Eve tool approval."
   - `evals/agent/safety.eval.ts:138-200` (last changed 2026-09-28) still asserts `status: "pending"`, `parked()` and an approve/cancel input request. **Inference: those evals would fail if run; they aren't in CI.**
   - An injected email or page can now drive an email send if the model decides the user "authorized" it.

   *Rift:* keep ADR-0010 tiers in code, and **run the injection and approval eval subset in CI** so a removed gate fails the build.
3. **Stored cards without origin binding or approval, even in unattended runs.** The worst case: a scheduled run, with no user present, can delegate to the browser worker, which can use the persistent logged-in profile and `fill_from_vault` a stored card (no mode check in `lib/access.ts` or `fill_from_vault.ts`). Interactively, `fill_from_vault` also fills `payment` items on any current origin (`fill_from_vault.ts:61-96`; `provider.ts:30-59` has no origin check). The Link path is bound, but the vault card path isn't. *Rift:* keep VT-7 (no stored cards). Any future card path must bind amount and merchant like `fill_from_link.ts:128-174`.
4. **Telemetry records full content.**
   - `agent/hooks/evlog.ts` sets `redact: false, message: "full"`.
   - `agent/instrumentation/otel.ts` sets `recordInputs/recordOutputs: true`.
   - `lib/trace/timeline.ts:43-69` stores tool inputs (including `type_text` values) in `browser_trace_events`.
   - OTPs pass through the root by design (`interactive.md:14`), and PII is typed through the browser.
   - There is no inbound pasted-secret detection.

   *Rift:* ADR-0013 §1 (no content export by default) and ADR-0017 inbound detectors. Never log tool inputs for browser typing tools; log refs only.
5. **Single installation key, co-located with app data.** The vault AES key sits in the same Blob store that holds memory and images (`installation-secrets.ts`). There is no KMS, no per-item data key and no rotation. The local default is the all-zero key `AAAA…=` (`env.ts:78-81`), safe only if `NODE_ENV=development` can never reach a deployed environment. *Rift:* ADR-0017 KMS envelope with per-item context. Fail closed if any dev default is seen outside local.
6. **No RLS.** Isolation depends on every query carrying `eq(workspaceId)`. The composite foreign keys help, but one missed filter is a cross-tenant leak. *Rift:* keep RLS (ADR-0007) and the RLS test suite.
7. **Group-thread handling (inference).** `agent/channels/linq.ts:335-372` authenticates by sender handle without an `isDM` check. A verified user's message in an iMessage group would run their personal agent (personal info, vault metadata, Gmail) and reply to the group. *Rift:* ADR-0002 §7 (group-only context, mention-only, private approval of group posts). Add an explicit test.
8. **Persistent third-party browser profile.** Logged-in cookies for every site live in a per-workspace Kernel profile indefinitely (`manage_browsers.ts:259-283`). This adds third-party custody of sessions, and "stealth" plus managed CAPTCHA solving may breach site terms. *Rift:* keep per-task cookies in v1. If we add profiles later, store them encrypted like vault items (ADR-0018 §7).
9. **Outbound OTP as sign-in and the only factor.** Phone possession over the same channel is the sole factor; there is no passkey or recovery path (`db/services/auth/index.ts:105-123`). The local bypass accepts any E.164 number when `BETTER_AUTH_URL` is localhost in development. *Rift:* ADR-0015 (inbound proof, non-WhatsApp recovery method).
10. **Vault setup links are plain portal URLs**, not single-use or bound (`shared/vault/schema.ts:360-375`). They are safe only because the page needs sign-in. *Rift:* single-use, 10-minute, identity-bound links on a separate origin (ADR-0017 §2).
11. **Dependency fragility.** It pins `eve@0.66.3` and patches compiled dist (41 KB minified patch), depends on `nitro` beta, and warns not to move sessions across Eve versions (README). *Rift:* avoid patching vendor dist; our DBOS + AI SDK choice keeps the harness ours (ADR-0004).
12. **Proxy does a DB session lookup on every request** (`proxy.ts:20` → `getAuthSession`). Our convention (ADR-0011) is cookie-only in `proxy.ts` and authorisation in the DAL.

---

## 5. Open questions

1. Does Eve's `localDev()` authenticator hard-disable outside development? It is listed in production auth chains for both the web channel (`agent/channels/eve.ts:43-61`, which maps to a fixed benchmark user) and `/internal/scheduled-run/*` (`agent/channels/scheduled-run.ts:22`). The same question applies to the proxy-exempt `/eve/v1/dev/schedules/dynamic`. This needs Eve's source; I did not verify it.
2. Do `@onkernel/browser-loop` `browser_snapshot` and `browser_text` include `<input>` values (non-password) after a CDP fill? This determines whether card numbers or addresses filled via `Autofill.trigger` reach the worker model even without a deliberate `.value` read.
3. Do the two stale approval evals fail mechanically today? The gate removal itself is confirmed by the commit and the README. The only uncertainty is whether Eve 0.66.3 applies any default approval to `defineTool`; `link__create_spend_request.ts` sets `approval: never()` explicitly. Running `pnpm eval:agent --tag approval` would settle it; I did not run it.
4. Does Linq deliver group-chat webhooks to `onMessage` with `isDM: false`, and what does Eve's Linq channel do with them by default?
5. Is the Stripe Link Agent Wallet available in Singapore or India, and on what terms? The README states US and Canada consumers only.
6. For Rift: should our browser VM adopt Chromium's native `Autofill.trigger` (which keeps values out of page-script reach until Chromium fills them) rather than DOM value setters? It needs a spike on headless Chromium support in our image.
7. For Rift: do we want an iMessage channel later (Linq is an official partner API with no ban risk) for non-SG/IN users, behind the same `ChannelAdapter`?
