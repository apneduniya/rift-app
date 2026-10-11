> Status: Research input · Reviewed 2026-10-11 by a research agent (read-only; nothing installed or run) · Key findings spot-checked against the code · Recommendations here are input; ADRs decide.

# Open Instinct: code review and comparison with Rift

- Repo reviewed: `github.com/mariagorskikh/open-instinct`, cloned at `/tmp/oi-a/repo`, HEAD `638c657` (2026-10-07).
- Rift docs compared: `rift-app/docs` (PRD, architecture overview, ADR-0002/0004/0005/0006/0008/0010/0016/0017/0018, threat model), as of 2026-10-11.
- Method: read-only access. Nothing was installed, built or run, so test results and runtime behaviour come from the code, not from running it. Claims marked **(inferred)** come from reading code and were not confirmed by running it. All file paths below are relative to the repo root unless they start with `rift:`.
- Coverage:
  - **Read closely:**
    - packages: `core` (all of `src`), `server` (`http`, `boot`, `file-tools`, `skills`, `bind`, `main`, `maritime-schedules`), `gateway` (all of `src`), `apps` (`composio`, `wrap`, `capabilities`), `payments` (`tools`, parts of `wallet` and `oauth`), `inkbox` (`signature`, `inbox`, `tools`, part of `events`), `computer/desktopd`, `network` (`guidance`, tool metadata, part of `oip`);
    - skills: `skills/README.md` and three `SKILL.md` files;
    - docs: `ARCHITECTURE`, `SECURITY`, `PERMISSIONS`, `PROTOCOL`, `research/INSTINCT.md` §1-9, plus sections of `PAYMENTS`, `INKBOX`, `DEPLOY-MARITIME`, `FAQ`, `LAUNCH` and `research/REQUIREMENTS`;
    - CI, `deploy/`, `.gitleaks.toml`, `LICENSE`.
  - **Spot-checked for keys and tokens only:** CLI `dev`, `init`, `invite`, `local`, `secrets`.
  - **Skimmed or listed only:** the other CLI commands, `examples/`, most test files, `TECH-REFERENCE`, `BUILD-BRIEF`, `KEYS`, `CUSTOMIZE`, `SELF-HOST`, `COMPOSIO`, `CONTEXT`, the `docs/assets` mocks.

---

## 1. What it is, how mature it is, licences

### 1.1 What it is

Open Instinct is an open-source copy, written from scratch, of Instinct (Spear Street Technology): a personal agent you text. Its own words: "An open-source personal agent you text. It has its own computer, does real tasks, and coordinates with the agents of people you trust" (`README.md`).

It builds almost everything on hosted vendors:

| Concern | Vendor or library | Where |
|---|---|---|
| Phone number, iMessage/SMS, email, A2A endpoint, webhooks | Inkbox (`@inkbox/sdk`) | `packages/inkbox` |
| Per-user hosting: Firecracker microVM, sleep/wake, `/data` volume, Linux desktop | Maritime (`maritime-sdk`) | `packages/gateway`, `packages/cli`, `packages/computer` |
| Agent loop, sessions, file and bash tools, MCP client, skills loader | Pi (`@earendil-works/pi-*` 1.0.1) | `packages/core`, `packages/server` |
| App connectors (Gmail, Calendar, Contacts, "1000+") | Composio Tool Router over MCP | `packages/apps` |
| Payments | Stripe Link Agent Wallet (one-time cards) | `packages/payments` |
| Live web answers | Context.dev (optional), Brave/DuckDuckGo | `packages/context`, `packages/core/src/core-tools.ts` |
| Model | Any Pi provider. Default `anthropic/claude-fable-5-1` | `packages/core/src/model.ts` |

### 1.2 Maturity

| Signal | Finding |
|---|---|
| Age and history | 38 commits from 2026-10-03 to 2026-10-07 (five days). Authors: Maria Gorskikh (23 commits under two identities) and five outside contributors with 1 to 7 commits each (`git log`). The first commit already holds the whole runtime ("LibreInstinct: runtime, channels, network, server, gateway, cli"). |
| Version | 0.1.0 in every `package.json`. README: "Live iMessage and Maritime deployment were exercised against real identities during development; treat them as beta." |
| Tests | vitest in all 9 packages. The README says 837 tests; `docs/ARCHITECTURE.md` says 725 (dated 2026-10-03). Counting `it(`/`test(` lines in `packages/*/test/*.ts` gives about 830: core 221, inkbox 135, server 94, cli 83, apps 66, payments 66, network 65, gateway 57, computer 43. The regex missed `packages/context/test/tools.test.ts`. **Not run here.** |
| End-to-end check | `packages/server/src/smoke.ts` boots a real agent with Pi's faux model and checks four flows over HTTP: owner, stranger, schedule, and a stranger's A2A task that is declined with the owner notified. `examples/dinner-a2a.mjs` runs two agents over a stubbed A2A transport. Live Inkbox and Maritime have no automated tests (`docs/LAUNCH.md` "Honest caveats"). |
| Evals | None. There is no prompt-injection or adversarial fixture suite, although `docs/research/REQUIREMENTS.md` NF-I-5 lists one as a MUST. A grep of the test folders for injection fixtures finds nothing. |
| CI | `.github/workflows/ci.yml`: install with frozen lockfile, build, typecheck, test, smoke, then a grep for key shapes. `secret-scan.yml`: gitleaks over full history with custom rules in `.gitleaks.toml`. `build-images.yml`: multi-arch agent and gateway images pushed to GHCR. `.github/CODEOWNERS` and a PR template exist. There is no linter beyond `tsc --noEmit`, no dependency audit and no Renovate/Dependabot. |
| Production readiness | Low. All state is JSON and JSONL files on one disk (`packages/core/src/state.ts` writes via temp file and rename). There is no database, no migrations, no cross-process locking, no metrics or tracing (console logs plus a small JSON logger in `packages/gateway/src/logger.ts`), no backup tooling (only documented in `docs/SELF-HOST.md`), and no data-deletion command (`docs/FAQ.md` §19). The gateway's dedupe and signup rate limits are in memory and reset on restart (`docs/SECURITY.md` "What is not protected against"). |
| Documentation | Very good. `docs/ARCHITECTURE.md`, `SECURITY.md`, `PERMISSIONS.md` and `PROTOCOL.md` are clear and mostly match the code (drift is listed in §4c). `docs/research/INSTINCT.md` is a sourced, 626-line profile of Instinct and useful competitive intelligence for Rift. |

### 1.3 Licences

- **Repo:** MIT, "Copyright (c) 2026 Maria Gorskikh" (`LICENSE`). Code can be copied if the copyright and permission notice is kept.
- **Key npm dependencies:** checked at the exact versions pinned in `pnpm-lock.yaml` against registry metadata on 2026-10-11:

| Package (locked version) | Licence |
|---|---|
| `@earendil-works/pi-agent-core`, `pi-ai`, `pi-coding-agent`, `pi-mcp` 1.0.1 | MIT |
| `@composio/core` 0.22.0 | ISC (permissive) |
| `@inkbox/sdk` 0.7.13 | MIT |
| `maritime-sdk` 0.9.0 | MIT |
| `@stripe/link-sdk` 0.11.0 | MIT |
| `pdfkit` 0.20.2 | MIT |
| `typebox` 1.3.27 | MIT |

- No copyleft licences appear in the direct dependencies. Transitive dependencies were not audited.
- **Caveat:** the SDKs are permissive, but Inkbox, Maritime, Composio, Stripe Link and Context.dev are proprietary hosted services with their own terms. Adopting any of them in Rift is a vendor decision that needs an ADR (`rift:AGENTS.md`).

---

## 2. Architecture

### 2.1 Components and data flow

```mermaid
flowchart TB
    subgraph People
        OWN["Owner (iPhone: iMessage/SMS)"]
        TP["Contacts / strangers<br/>(iMessage, SMS, email)"]
        PEER["Other Open Instincts / A2A agents"]
    end

    subgraph Inkbox["Inkbox (SaaS)"]
        RT["Shared router number<br/>'connect @handle'"]
        ID["Identity @handle:<br/>iMessage · SMS · mailbox · A2A endpoint"]
        WH["Signed webhooks<br/>HMAC(request_id.timestamp.body)"]
    end

    subgraph GW["gateway (one per deployment)"]
        SU["Signup + connect pages<br/>(provision identity + VM)"]
        GV["verify signature per user<br/>DurableInbox (webhook-inbox.json)"]
        RL["relay: POST Maritime /api/agents/{id}/chat<br/>'@@instinct-event@@'+JSON"]
        US[("users.json (0600)<br/>identity keys, signing keys")]
    end

    subgraph MAR["Maritime (SaaS): one Firecracker microVM per user"]
        subgraph VM["agent VM (desktop: true, 4 GiB / 2 vCPU)"]
            SRV["server: /health /chat /schedules<br/>/webhooks/inkbox /oauth/link/callback"]
            RTM["core AgentRuntime<br/>principal → policy guard → Pi Agent per conversation"]
            TOOLS["tools: memory · schedule · web · files+bash · send_message/send_file<br/>· network/A2A · app_* (Composio MCP) · payment_* · computer"]
            DESK["desktopd :5911<br/>XFCE · Chromium · LibreOffice"]
            DATA[("/data: config, policy, contacts, MEMORY.md, journal,<br/>sessions/*.jsonl, audit.jsonl, approvals, schedules,<br/>secrets/ (0600), workspace/")]
        end
        WAKE["sleep/wake · schedule wakes<br/>(/api/agents/internal/schedules)"]
    end

    LLM["Model provider<br/>(operator's ANTHROPIC_API_KEY or Maritime LLM proxy)"]
    CMP["Composio (per-user session, OAuth tokens)"]
    LINK["Stripe Link (spend request → owner approves → one-time card)"]

    OWN -- "text 'connect @handle' once" --> RT --> ID
    OWN <--> ID
    TP <--> ID
    PEER <-- "A2A JSON-RPC (OIP/1 data part)" --> ID
    ID --> WH --> GV --> RL
    SU --> ID
    SU --> MAR
    RL --> WAKE --> SRV
    SRV --> RTM --> TOOLS
    TOOLS --> DESK
    TOOLS --> DATA
    RTM --> LLM
    TOOLS --> CMP
    TOOLS --> LINK
    TOOLS -- "outbound iMessage/SMS/email/A2A reply" --> ID
    SRV -- "push schedules" --> WAKE
```

### 2.2 Deployment model

There are three deployment shapes (`docs/ARCHITECTURE.md` "Deployment shapes"):

1. **Gateway plus Maritime, many users.** The gateway handles signup:
   - It provisions an Inkbox identity, mints an identity-scoped key, sets a signing key, subscribes webhooks to `/webhooks/inkbox/{userId}`, then creates a Maritime agent with `framework: "custom"`, `desktop: true`, `externalId = userId` and `idleTtlSeconds = 900`, injecting env vars (`packages/gateway/src/provision.ts:102-150`, `248-305`).
   - Creation is idempotent: it looks up the agent by `externalId` before POSTing and handles a 409 race (`provision.ts:204-226`).
2. **Maritime, one user:** `instinct deploy` (`packages/cli/src/commands/deploy.ts`).
3. **Self-hosted:** `instinct dev --tunnel` runs the server locally and opens an Inkbox tunnel to a second listener on loopback that serves only `/health` and `/webhooks/inkbox` (`packages/server/src/http.ts:298`, `392-399`).

The agent image is `deploy/Dockerfile.agent`:

- Node 22 slim, plus python3, curl and git.
- It runs as uid `instinct` via `setpriv` in `deploy/entrypoint.sh`.
- Maritime's BYO contract: bind `0.0.0.0:$PORT` (18789), `GET /health`, `POST /chat` answering within 30 s, state under `/data`, optional `GET /schedules`.

### 2.3 Per-user isolation

- Each user gets one Maritime Firecracker microVM. Inside it run the agent process, the Pi loop, the desktop with Chromium, the user's `/data` (including OAuth tokens under `secrets/`), and every env-var credential. The model, the browser, the credentials and the shell all share one VM and one uid.
- Isolation between tenants depends on Maritime.
- Inside the VM, the boundaries are:
  - the policy guard, for non-owner principals;
  - a workspace path guard on read/write/edit/ls/grep (`packages/server/src/file-tools.ts:122-165`);
  - an env allowlist for `bash` (`file-tools.ts:50-80`).

  The code says plainly: "bash is still a real shell ... It can read any file the process uid can read" (`file-tools.ts:16-19`).
- There is no egress control inside the VM.

### 2.4 State and persistence

- All state is files under `$INSTINCT_DATA_DIR` (`docs/ARCHITECTURE.md` "State on disk"). Transcripts are Pi JSONL per conversation key (`runtime.ts:1050-1070`).
- Context management: keep the last 60 messages or 240k characters and fold older turns into a crude extract-based "[Conversation summary]" (`runtime.ts:86-89`, `1078-1159`). This is not model-based compaction.
- Delivery durability uses two mechanisms:
  - **`DurableInbox`** (`packages/inkbox/src/inbox.ts`) writes admission to disk with fsync before the webhook is acknowledged. On restart, a receipt left `running` becomes `uncertain` and is not replayed (`inbox.ts:38-42`, `134-141`).
  - **`processing-events.json`** in the runtime throws `InboundUncertainError` for an event that was mid-run during a crash (`runtime.ts:383-412`).

  This "no replay after an uncertain side effect" rule is the same one Rift adopted from Cantelop (rift:ADR-0016 §4.6).

### 2.5 How messages wake the agent

1. Inkbox posts a signed webhook to the gateway.
2. The gateway verifies the signature with the user's key (`packages/gateway/src/server.ts:288-307`, `relay.ts:63-66`), stores the event in a durable inbox, and relays it to Maritime's `/api/agents/{id}/chat` wrapped in a `@@instinct-event@@` envelope (`relay.ts:119-138`).
3. Maritime wakes the VM (about 1 to 3 s per `docs/DEPLOY-MARITIME.md` "Costs and limits") and calls the agent's `/chat`.
4. The agent decodes the envelope **without re-verifying it** (`http.ts:168-185`). It trusts that only Maritime's authenticated API can reach `/chat`.
5. The runtime waits up to `INSTINCT_REPLY_BUDGET_MS` (20 s), then acknowledges ("On it. I will text you when it is done.") and delivers the final reply later through Inkbox (`runtime.ts:358-381`, `1291-1302`).
6. A new message to a busy conversation becomes `agent.steer()` (`runtime.ts:475-478`).

### 2.6 Scheduling and proactivity

- `schedules.json` holds cron (5-field, IANA tz, a dependency-free matcher in `packages/core/src/scheduler.ts`) or one-shot `at` jobs, each with a prompt.
- An in-process 30 s timer marks a job as run **before** firing it, so execution is at most once (`scheduler.ts:333-346`).
- While asleep, the agent pushes its schedule list to Maritime's `/api/agents/internal/schedules` so the platform wakes the VM (`packages/server/src/maritime-schedules.ts`). A wake arrives as `/chat` with `source: "scheduled"` (`http.ts:203-218`).
- Each run executes **as the owner, with every owner tool**, on `scheduled:<id>`, and the result is texted to the owner (`runtime.ts:497-512`).
- Missing compared with Rift:
  - no backfill;
  - no notification gate;
  - quiet hours and a daily proactive cap exist only as prose in `skills/daily-brief/SKILL.md`, not in code.

  `REQUIREMENTS.md` US-P-1 and US-P-6 list them as MUST.

### 2.7 Memory

- Memory is two human-editable markdown files: `memory/MEMORY.md` (durable) and `memory/journal/YYYY-MM-DD.md` (`packages/core/src/memory.ts`).
- `memory_write` only appends. There is no provenance, no confirmed or inferred status, no forget semantics, no vector search and no extraction step.
- The owner's prompt gets a 4,000-character digest: 60% durable, 25% today's journal, 15% yesterday's (`memory.ts:101-111`).
- Non-owners at tier `partner`/`family`/`friend` get only the body under a `## Preferences` heading (1,500 or 600 characters). An unstructured MEMORY.md shares nothing (`memory.ts:89-95`, `runtime.ts:870-879`). This is a simple, privacy-first default.
- Bug: journal dates use process-local time (`memory.ts:18-23`), not the owner's timezone (Maritime VMs are likely UTC; **inferred**).

### 2.8 Prompt and persona

- The prompt is a list of named layers, each tagged with the file that controls it (`packages/core/src/prompt.ts:42-79`): identity (persona file plus a config override), standing instructions (`AGENTS.md`), owner, principal, channel etiquette, "reach" ("everything happens in this chat"), a "what is set up right now" summary, rules, memory, skills, pending approvals, long tasks, now, extra.
- `instinct prompt --layers` shows each layer and its source (`packages/cli/src/commands/prompt.ts`). `PERSONA.md` and `AGENTS.md` in the data dir are owner-editable (`docs/CUSTOMIZE.md`).
- The whole system prompt is rebuilt before every run (`runtime.ts:217-224`). Memory, approvals and the setup summary sit in the middle, so prompt caching mostly misses (**inferred** from ordering; it conflicts with Rift's P8).

### 2.9 Skills

- Skills use the Agent Skills standard (agentskills.io): `skills/<name>/SKILL.md` with YAML frontmatter `name` and `description`, plus an optional `disable-model-invocation` (`skills/README.md`). Claude Code and Pi read the same format.
- Pi's `loadSkillsFromDir` loads them. They are indexed in an `<available_skills>` block and opened with a `load_skill` tool that takes a name, never a path (`packages/server/src/skills.ts`).
- 12 skills ship: onboarding, scheduling, dining, travel, rides, email-triage, research, purchases, files, daily-brief, trusted-network, maritime-computer. Each is under 120 lines with worked examples and a "Do not" list.

### 2.10 Tool registry and policy guard

- Every tool is a Pi `AgentTool` (TypeBox schema) with `meta: { capabilities[], group, amountUsd?(), describe?() }` (`packages/core/src/tools.ts`, `types.ts`).
- The policy runs twice:
  1. **Visibility:** a tool is shown only if every capability `canEver` be allowed for the principal (`runtime.ts:897`).
  2. **Enforcement:** `beforeToolCall` runs `policy.evaluate` on every call (`runtime.ts:614-684`).
- Evaluation (`packages/core/src/policy.ts:237-321`):
  - Every capability on the tool must pass. Deny beats ask, which beats allow.
  - Grants are time-boxed, with a window and `maxUsd`, and can lift `no`/`ask`.
  - `limit` sends the call to the spend policy (`perActionUsd`, `perDayUsd` from the audit log, `askAbove`, `neverWithoutAsk` substrings, allowed and blocked merchants). A blocked merchant is denied for every tier, matched anywhere in the serialized arguments (`policy.ts:140-147`, fixed in commit `c2e46aa`).
- The tier-by-capability table is code (`policy.ts:31-60`) and mirrors `docs/PERMISSIONS.md`.
- Composio tools are mapped from slug to capability (`packages/apps/src/capabilities.ts`). Gmail send/reply/draft map to `email.send`, calendar writes to `calendar.write`, unknown toolkits default to owner-only, and payment toolkits get `purchase`.
- When a non-owner is denied, the requester gets a polite no and the owner gets one text per conversation per hour ("Sam's agent ... asked to read your calendar; I declined.") (`runtime.ts:641-646`, `packages/core/src/notifier.ts`).

### 2.11 Approvals

- An `ask` outcome creates an approval with a 4-character token (31-character alphabet with no look-alikes) and texts it to the owner. The TTL is 2 hours (`packages/core/src/approvals.ts:18-22`).
- Reply rules (`approvals.ts:211-251`):
  - A reply naming the token always counts.
  - A bare "yes"/"no" counts only when exactly one approval is pending, the text is a strict short verdict, and one of these holds: the owner used an explicit verb, the approval text was the last thing sent to the owner, or the request was the owner's own with no money involved.
- Approvals can be settled only from iMessage, SMS or local chat, never from email, A2A or a group (`runtime.ts:102`, `458`).
- After a yes, the model retries the **exact call**: same conversation, requester, capability, tool, a sorted-key SHA-256 hash of the arguments, and an amount within 5%. It is consumed once within 15 minutes (`runtime.ts:964-987`, `1229-1242`).

### 2.12 Trust tiers and the agent-to-agent protocol

- There are six tiers: owner, partner, family, friend, contact, stranger.
- **Principal resolution** (`packages/core/src/principal.ts:122-160`):
  - `chat`/`scheduled`/`system` → owner.
  - A2A → looked up by caller handle.
  - Email from the owner's own address → `owner:email` at **partner** tier, because a From header can be forged (`principal.ts:42-81`).
  - Phone → owner, else a contact, else a stranger.
- **Strangers:** an intro only, may leave a message, and are rate limited (3 conversations a day, 10 messages each) (`runtime.ts:442-448`, `1021-1043`).
- **Group threads:**
  - Each participant gets their own runtime key and transcript: `imessage:<conv>:<principal>` (`runtime.ts:1313-1317`).
  - The owner's turns in a group run at the lowest tier present; an unknown member counts as a stranger (`runtime.ts:905-919`).
  - Approval texts go only to the owner's private thread (`runtime.ts:792-810`).
- **OIP/1** (`docs/PROTOCOL.md`, `packages/network/src/oip.ts`) runs on A2A 1.0 hosted by Inkbox:
  - Each message has a plain `text` part and a typed `data` part with intents `propose_times`, `request_freebusy`, `accept`, `decline`, `confirm`, `ask`, `inform`, `share` and `book_request`.
  - Admission has two gates: Inkbox contact rules, then the local tiers.
  - `ask_instinct` fans a group plan out as N two-party tasks.
  - The worker side reloads task state from Inkbox before acting and refuses stale or cancelled tasks (`runtime.ts:531-612`).

### 2.13 Payments and spend policy

`packages/payments` and `docs/PAYMENTS.md`:

1. The owner connects Stripe Link through OAuth PKCE. The verifier and state are kept in `secrets/link-oauth.json`, tokens in `secrets/link-tokens.json` (`wallet.ts:27-28`, `95-108`).
2. `payment_request` runs only after the core spend policy passes. It creates a Link spend request and texts the owner Link's approval URL, which lasts 10 minutes (`payments/src/tools.ts:97-178`).
3. After approval, `payment_status` returns the one-time card **once, in the tool result, to the model**: number, expiry, CVC, name and billing address (`tools.ts:303-322`). The model then types it into checkout on the desktop.

Per the docs, Link Agent Wallet serves the US and Canada only, in USD (`docs/PAYMENTS.md` "What is not supported"). That is not verified with Stripe, but it bears on Rift's ADR-0017 "SG coverage unknown".

### 2.14 Computer and desktop use

- With `desktop: true`, Maritime runs XFCE, Chromium and LibreOffice, plus `desktopd` on `127.0.0.1:5911`.
- Tools: `computer`, `computer_batch`, `request_takeover`, `takeover_status`, `computer_read_file`, `computer_write_file`, all tagged `computer.use`, owner only (`packages/computer/src/desktopd.ts:171-320`).
- Logins, 2FA, CAPTCHAs and payment confirmations go through **human takeover**: the owner finishes the step live on the desktop from the Maritime dashboard.
- Browser sessions persist in the VM profile (`docs/SECURITY.md`).
- There is no vault, no secret filler and no approval gate on form submits, so the owner's `computer.use` is a flat `yes`.

### 2.15 Onboarding and signup gateway

- The gateway signup form takes name, phone (E.164), optional email, handle, and an invite code when `GATEWAY_SIGNUP_SECRET` is set (`packages/gateway/src/validate.ts`).
- Starting with an Inkbox admin key and no invite code fails unless `GATEWAY_ALLOW_OPEN_SIGNUP=1` is set (`gateway/src/main.ts:80-90`).
- Signup caps: 5 per IP per 10 minutes, 20 pending per hour (`limits.ts`).
- Responses do not reveal whether an account exists; the same 202 is returned either way (`server.ts:210-259`).
- The user then texts `connect @handle` to Inkbox's shared router (`docs/INKBOX.md` "The shared router"). Inkbox enforces "the human must text first".
- In-chat onboarding is a skill (`skills/onboarding/SKILL.md`) that asks one question per message and saves each answer with `memory_write`.

### 2.16 Secrets and keys

- Provider keys live in env vars. Gateway-provisioned VMs receive the **operator's shared** `ANTHROPIC_API_KEY`, `COMPOSIO_API_KEY` and `LINK_CLIENT_SECRET`, marked `isSecret` for Maritime (`provision.ts:102-134`).
- Per-user Inkbox key and signing key: VM env, and in the gateway's `users.json` (0600).
- Link tokens: `secrets/` files at mode 0600, owned by the same uid that runs the agent and `bash`.
- `bash` gets a scrubbed environment: an allowlist, and any name matching KEY/SECRET/TOKEN/PASSWORD/CREDENTIAL is dropped (`file-tools.ts:49-80`).
- `ANTHROPIC_OAUTH_TOKEN` is accepted as an alias for the Anthropic key (`packages/server/src/boot.ts:365`). The code does not promote it, but it is the subscription-token path Rift's ADR-0005 says Anthropic forbids for third-party products.

### 2.17 Observability

- `audit.jsonl` is append-only. It records inbound, outbound, tool_call (with a 300-character result preview), policy, approval, spend, schedule and error (`packages/core/src/audit.ts`, `runtime.ts:686-701`). It also feeds the daily spend total.
- The owner can read it in chat with `audit_read` ("what did you do today").
- There are no metrics, traces or cost tracking, and the `/status` JSON is minimal (`http.ts:244-261`).
- `REQUIREMENTS.md` B-14 promises a "hash-chained" audit. The code is a plain append (`audit.ts:30-33`).

### 2.18 Testing

- Unit tests cover:
  - the policy table, including special rows checked against PERMISSIONS.md;
  - approval parsing, envelope and webhook signature, the SSRF guard, the file guards, the scheduler, principal resolution and OIP;
  - gateway signup and relay, and PKCE.
- The faux-model smoke test covers the end-to-end paths listed in §1.2.
- There is no injection or red-team suite, no model evals, and no live integration tests.

---

## 3. Side-by-side with Rift

Labels used in the table:

- **Same:** both take the same approach.
- **Different:** a neutral difference driven by context.
- **Better in theirs:** Open Instinct is ahead.
- **Better in ours:** Rift's design is ahead. Rift is still at the docs stage, so this compares designs, not working code.

Where a dimension genuinely splits, two labels are given, each with its scope in brackets.

| Dimension | Open Instinct | Rift | Verdict and reason |
|---|---|---|---|
| Primary channel | iMessage/SMS/email via Inkbox, a paid SaaS that delivers on a shared router line; the human texts first | WhatsApp via Baileys on a Rift-owned number, plus web-chat fallback (ADR-0002) | **Different.** Inkbox is sanctioned but iMessage-centric and US-oriented, with plan caps on unique recipients (`docs/DEPLOY-MARITIME.md` "Costs and limits"). Rift serves SG/IN WhatsApp users at ToS risk. On Inkbox's shared router, iMessage/SMS reach only people who texted the agent first. Inkbox enforces this, not Open Instinct's code. A dedicated Inkbox line can start conversations, within rate limits (`docs/INKBOX.md` "Dedicated lines"). The agent's email has no such limit. Rift's reply-first rule is its own policy (ADR-0002 §3). |
| Channel abstraction | `InboundMessage` / `Outbox` interfaces in core; Inkbox is the only adapter | `ChannelAdapter` + `send_to_user` + renderer (overview §5) | **Same** (concept) / **Better in ours** (a single `send_to_user` output tool plus a per-channel renderer is cleaner). |
| Identity and phone proof | Signup form takes a typed phone with no proof. Ownership is in practice established when that phone texts `connect @handle` (Inkbox) | Proof only by the user's inbound message, linked by a code (ADR-0015, ON-1/2) | **Better in ours.** Their gateway can create an agent "owned" by any number. An optional `notifyExisting` hook would text that number, but the shipped `gateway/src/main.ts` does not wire it (`server.ts:240-259`). |
| Per-user isolation | One Maritime microVM per user holding model, browser, shell, creds and data, all on one uid | Box VM (CLI only) + toolhost + separate browser VM + vault service (ADR-0016/0017/0018) | **Better in ours.** Theirs puts every secret within reach of the model's shell. |
| Agent harness | Pi loop in-process inside the VM, any provider, the operator's API key | Unmodified Claude Code/Codex on the user's plan in the box; Rift-key harness for onboarding and fast tasks (ADR-0004/0005/0016) | **Different.** Theirs is simpler and provider-neutral; Rift's carries model cost on users' plans but adds terms risk (Q1). |
| Durable execution | JSON files; DurableInbox with `uncertain`; processing-events; single process | DBOS workflows on Postgres; every tool call a step; `dispatched`/`interrupted` (ADR-0006) | **Better in ours** (scale, crash safety) / **Same** (the "never replay an uncertain side effect" rule). |
| Fast ack / long tasks | Reply within 20 s or acknowledge, then deliver via outbox; steer on new message | Batch 2.5 s, pre-empt, honest "I'm slow" after 10 s | **Same.** Their steer-into-running-turn is worth matching in the box (queue/steer modes). |
| Scheduling | Cron with tz in `schedules.json`, at most once, Maritime wake; runs as owner with all tools | DBOS schedules per routine, `cronTimezone`, backfill; routines proposed and confirmed (RT-1, ON-7) | **Better in ours.** Theirs has no backfill, and scheduled runs carry full owner power with untrusted mail in context. |
| Proactivity gate | Prose in skills only | Notification gate: importance, quiet hours, budget, dedupe (RT-3) | **Better in ours.** |
| Memory | MEMORY.md + daily journal, editable; Preferences section shared by tier | 5 layers, facts with source, status, validity and visibility; forget semantics; pgvector (ADR-0008) | **Better in ours** (provenance, correction) / **Better in theirs** (simplicity, the "unstructured shares nothing" default). |
| Prompt assembly | Named layers with source files, rebuilt per run, inspectable via CLI | Cache-stable section order, hashed sections (overview §7) | **Better in theirs** (transparency: each layer is mapped to its source file) / **Better in ours** (caching: their ordering defeats it). |
| Skills | Agent Skills `SKILL.md` directories + `load_skill` | Flat `skills/*.md` + `skill_read` (overview §7, ADR-0004) | **Better in theirs.** The standard format is what Claude Code (Rift's box CLI) reads natively. ADR-0016 §5 gives Claude Code an explicit tool allowlist, which probably has to include Claude Code's skill-loading tool for native loading to work. Verify in the spike. |
| Tool policy model | Capability tags × 6 tiers × time-boxed grants; deny>ask>allow; visibility + guard | Risk tiers read/internal/household-auto/outward/forbidden (ADR-0010) | **Different.** Theirs gates **who** may ask; Rift's gates **what kind** of action. Rift needs both once households and third parties arrive. |
| Outward actions by the user's own agent | Owner tier is `yes` for email.send, calendar.write and plans.commit; `send_message`/`send_file` need only `converse` | Every outward action needs auto-review + explicit approval; no "always allow" for sending (ADR-0010 §1, §6) | **Better in ours**, and this is the main design difference. |
| Untrusted content | Non-owner inbound, web_fetch, web_search and Context.dev are wrapped. App results (Gmail bodies), desktop screens and owner-sent forwards are not. Owner turns are never tainted | Fenced source documents + "turns triggered only by untrusted content cannot reach outward" + auto-review (ADR-0010 §3-4) | **Better in ours.** |
| Approval mechanics | Token + bare-yes rules, "last prompted" context, exact-call args hash, ±5% amount, single use in 15 min, carrier channels only, 2 h TTL | Approval id bound to prompt, verified identity, expiry 24 h, disambiguation (ADR-0010 §6a) | **Better in theirs** (concrete, implemented and tested parser) / **Same** (intent as ADR-0010 §6a). Port the parser rules. |
| Multi-principal trust | 6 tiers, grants, owner told on refusal, email-from-owner treated as partner, stranger limits | Household (2 adults), per-fact visibility, third parties only after they message first (FM-1/FM-5) | **Better in theirs** today; Rift has no principal or capability model for third parties. |
| Groups | Per-participant transcripts; cap to lowest tier present; approvals never from or into a group | Join after private yes; reply on mention; group-only memory; posts are approved outward actions (ADR-0002 §7) | **Better in ours** (join and post rules are stricter) / **Better in theirs** (per-participant keys and the tier cap fill a gap in Rift's design). |
| Agent-to-agent | OIP/1 over A2A 1.0 via Inkbox; fan-out; worker re-checks task state | None | **Better in theirs** (feature exists). Rift could use it later for household partners' boxes and for third-party agents. |
| Payments | Link one-time card per purchase; spend policy; **card PAN/CVC in model context** | v1: none, merchant payment links only; later wallet partner with YES per payment (VT-7/8) | **Better in theirs** (capability) / **Better in ours** (safety). Their card handling contradicts their own docs (§4c-4). |
| Browser / computer | Full desktop in the agent VM; human takeover for logins/2FA/pay; sessions persist; no submit approval | Separate per-task browser VM, vault filler by code, origin binding, redaction, outward submits approved (ADR-0018) | **Better in ours** (security) / **Better in theirs** (breadth: full desktop, LibreOffice, live takeover now). |
| Secrets / vault | Env vars + 0600 files on the agent's uid; shared operator keys in every VM | KMS envelope, toolhost-only credentials, separate vault service, gateway detectors for pasted secrets (ADR-0017) | **Better in ours.** |
| Connectors | Composio: 1000+ toolkits, per-user OAuth, connect link sent in chat | Google only, direct OAuth, incremental scopes (ADR-0009) | **Better in theirs** (breadth) / **Better in ours** (tokens stay in-house; fits Google Limited Use/CASA). |
| Observability / audit | audit.jsonl, readable in chat | audit_event + ADR-0013 evals and ops dashboards | **Better in ours** (design) / **Better in theirs** (the "ask what it did" UX, which already works). |
| Testing / evals | ~830 unit tests + faux-model smoke; no evals | Planned: injection eval set in CI, memory evals, chaos tests (ADR-0006/0008/0010/0013) | **Better in theirs** (tests exist today) / **Better in ours** (planned evals and chaos tests). |
| Hosting / data residency | Maritime/Inkbox/Composio SaaS (US vendors), or self-host | AWS ap-southeast-1, own Firecracker fleet | **Different.** Rift owns its region and isolation layer. |
| Licence posture | MIT, permissive deps, proprietary services | Rift bans AGPL/GPL/SSPL etc. (`AGENTS.md`) | **Same** (permissive licences, compatible). Code is copyable with the notice kept. |

---

## 4. Takeaways for Rift, ranked by impact

### 4a. Product concepts to adopt

1. **Group threads: per-participant context and a tier cap.**
   - What to take:
     - Key each group participant's turn to its own transcript: `group:<id>:<member>` (`runtime.ts:1313-1317`).
     - Run any member's request at the most restrictive level present (`runtime.ts:905-919`).
     - Never settle an approval from a group message.
     - Send approval prompts only to the requester's 1:1 thread (`runtime.ts:792-810`).
   - Where it maps: ADR-0002 §7 and ADR-0016 §4.7 (group-scoped context), RIFT-38, PRD FM-6.
   - Why first: these rules are cheap and close a real leak path when a mention in a group pulls the requester's private context.
2. **Deterministic approval reply parsing and exact-call consumption.**
   - What to take: the rules in `approvals.ts:7-13`, `65-81`, `211-251`, and the exact-call hash with single use in `runtime.ts:964-987`.
   - Where it maps: ADR-0010 §6a.
   - How to adapt for WhatsApp:
     - Accept a numbered reply ("1") or a quote-reply to the card as "names the token".
     - Accept a bare "yes" only when exactly one approval is open and the card was the last thing Rift sent.
     - Make the approval bind to the hash of the exact tool arguments, so an edited or retried call needs a new card.
3. **A principal and capability layer for people other than the user.**
   - Rift has users, household members, group members and later third parties (driver, helper) who message first (PRD FM-1/FM-5, ADR-0015). Adopt Open Instinct's resolve-principal-first step (`principal.ts`) and a small capability table per relationship (`policy.ts:31-60`).
   - Rift's version would have partner (household adult), group member, third party and stranger, with free/busy vs titles rows matching DEC-17.
   - Keep ADR-0010's risk tiers as a second, independent axis. The final decision is the stricter of the two.
   - Write an ADR: this is a security-boundary change under `AGENTS.md`.
4. **Refuse and tell the user.** When someone other than the user, such as a partner or group member, asks for something above their scope, refuse politely and send the user one throttled notice ("Arjun asked for your work meetings; I declined") (`runtime.ts:641-646`, `notifier.ts`).
   - Where it maps: household trust (PRD FM-1, threat-model T5). Record each notice as an `audit_event`.
5. **Forwarded or emailed content claiming to be the user is never the user.** Their `owner:email` downgrade (`principal.ts:42-81`) is the right rule for Rift's forwarding-address alternative (PRD FR-2). Mail arriving at a Rift address, even "from" the user, should be untrusted data and must never settle an approval. Add it to the threat model next to T26.
6. **"What Rift is told" transparency.** Their layer to source mapping (`prompt.ts:42-79`) and `instinct prompt --layers` fit a portal page that shows the sections Rift writes into the box's `CLAUDE.md`/`AGENTS.md` and where each comes from. This supports PRD principle 3 (visible, correctable). Keep Rift's cache-stable order: only the display borrows their idea.
7. **"What is set up right now" plus "everything happens in this chat."** These prompt sections (`prompt.ts:242-262`, `packages/server/src/setup-summary.ts`) stop the model inventing settings screens and tell it to send one link in chat instead. This directly serves PRD §3 ("never use words like OAuth") and ON-5a/ON-6.
   - Where it maps: overview §7, section 7 (turn context) or a stable section.
8. **"What did you do today?" in chat.** A read-only `audit_read`-style tool over `audit_event`, owner-scoped (`core-tools.ts:236-254`).
   - Where it maps: PRD principle 5 (honest status), PT-4. Cheap trust win.
9. **Stranger handling for third parties who message first.** One short intro, an offer to pass a message to the user, per-day caps, and no memory (`prompt.ts:179-183`, `runtime.ts:1021-1043`).
   - Where it maps: ADR-0015 non-allowlisted numbers and FM-5 third parties.
10. **Later (P2): typed agent-to-agent intents.** OIP/1's two-part message (readable text plus a typed `data` intent; `docs/PROTOCOL.md`) is a good model for Rift-to-Rift household coordination (two adults' boxes negotiating a pickup) or for third-party agents. Not v0.

### 4b. Code and file formats worth borrowing

Everything below is MIT. Keep the copyright notice in any copied file. Rift's stack is zod plus the Vercel AI SDK (ADR-0003/0004), not TypeBox plus Pi, so **port the logic rather than copying files verbatim.**

| Borrow | From | Use in Rift | Notes |
|---|---|---|---|
| Agent Skills `SKILL.md` directory format and the `load_skill` pattern (look up by name, never by path) | `skills/README.md`, `packages/server/src/skills.ts` | Change Rift's `skills/*.md` to `skills/<name>/SKILL.md` with `name`/`description` frontmatter, so the same files load natively in Claude Code inside the box (`.claude/skills/`) and through `skill_read` in the Rift-key harness | Update overview §7 and ADR-0004 item 5 in the same PR. Codex support for the same format is **not verified**; check in the ADR-0016 spike |
| Skill content as starting drafts | `skills/daily-brief`, `scheduling`, `email-triage`, `onboarding`, `trusted-network` | Morning brief, pickup coordination and onboarding playbooks | Rewrite for WhatsApp, families and Rift's tools. Keep their "Do not" list convention and worked-example style |
| Approval parser | `packages/core/src/approvals.ts` | ADR-0010 approval workflow (decided by code) | Replace the token with an approval id plus numbered options; keep the strict/casual word lists and the bare-yes rules |
| Exact-call binding | `runtime.ts:1229-1242` (`stableJson`, `hashArgs`), `964-987` (`consumeApproval`) | Toolhost idempotency and approval binding (ADR-0016 §4.6) | Rift already plans (turn id, tool call id) idempotency; add an args hash to the approval |
| Policy evaluator shape | `packages/core/src/policy.ts` (`evaluate`, grants with window/maxUsd, deny>ask>allow, blocked list scanned over the whole payload) | Relationship × capability table (4a-3) | Rift's outward tier must still always ask |
| SSRF guard | `packages/core/src/net-guard.ts`, `core-tools.ts` `fetchPublic` (resolve every host, block private/link-local/CGNAT/metadata v4+v6, follow redirects by hand, 1 MiB cap) | Toolhost `web_search`/fetch and the browser VM's navigation filter | Their doc calls 100.64/10 "cloud metadata"; it is mostly CGNAT. The code comment is correct (Alibaba 100.100.100.200; AWS/GCP/Azure use 169.254.169.254). Add DNS pinning, which they leave open |
| Untrusted wrapper | `prompt.ts:91-96` (`wrapUntrusted`, strips nested tags) | Fenced source documents (ADR-0010 §4) | Strengthen with a per-turn random delimiter, since a fixed tag name can be guessed |
| Webhook HMAC with a replay window | `packages/inkbox/src/signature.ts` | Pattern for any HMAC-signed webhook Rift accepts | Google Pub/Sub uses OIDC, not HMAC; pattern only |
| Durable inbox with an "uncertain" state | `packages/inkbox/src/inbox.ts` | Already covered by DBOS (ADR-0006). Confirms the design | Pattern only |
| Managed-fallback client for Maritime | `packages/gateway/src/provision.ts:136-226` (create body, idempotent create by `externalId`, 409 race), `packages/server/src/maritime-schedules.ts` (schedule push), `docs/DEPLOY-MARITIME.md` (BYO contract, 30 s `/chat`, 4 GiB/2 vCPU with desktop, 900 s idle TTL) | ADR-0016 §7 names Maritime as a managed fallback; this is concrete client code for that path | Vendor adoption needs an ADR |
| Signup abuse guards | `packages/gateway/src/limits.ts`, `validate.ts` (per-IP sliding window, pending cap, constant-time invite compare, "refuse to start open") | Waitlist and "say hello" web flow (ON-1/ON-3) | Small, self-contained |
| Slug-to-capability heuristics | `packages/apps/src/capabilities.ts` | Only if Rift ever adopts a broad connector catalog | Default-deny for unknown slugs is the part worth keeping |
| Competitive research | `docs/research/INSTINCT.md` | Extend the existing Instinct profile in `rift:docs/research/competitors.md` with: the incident table (§6), Link Agent Wallet mechanics and US/CA-only coverage, Trusted Person tiers and the "refuse and tell the owner" rule, and the Aug-Sep timeline | Sourced; dated 2026-10-03. `rift:docs/research/oss-landscape.md` already lists pi (MIT, row 2) and Maritime (managed-substrate table). Add Open Instinct there as a reference implementation |

### 4c. Things to avoid: weaknesses and security issues found

Ordered by severity. Items marked **(inferred)** were read from code and not run.

1. **The owner's own agent sends and commits without approval.**
   - The owner tier is `yes` for `email.send`, `calendar.write` and `plans.commit` (`policy.ts:40-45`).
   - `send_message` and `send_file` need only `converse` (plus `files.read`), so the owner's agent can send to any contact, number or address with no approval of its own (`packages/inkbox/src/tools.ts:217-264`, `313-363`).
   - In practice, Inkbox's shared router limits iMessage/SMS to people who already texted the agent. A dedicated line can start conversations, within rate limits (`docs/INKBOX.md` "Dedicated lines"). **Email from the agent's own mailbox to an arbitrary address has no such limit**, so email is the open path.
   - Combined with item 3, an injected instruction in a web page or an email read during an owner turn can produce an outward action. Their SECURITY.md admits this ("Prompt injection against the owner conversation").
   - Rift's ADR-0010 is right: do not relax it.
2. **`send_file` can send any file in the data directory to anyone.**
   - `resolveFilePath` accepts absolute paths "anywhere under dataDir" (`inkbox/src/tools.ts:139-152`). That includes `secrets/link-tokens.json`, `secrets/webhook.json`, every principal's `sessions/*.jsonl`, `contacts.json` and `audit.jsonl`.
   - The recipient can be any email address, or any phone the line may reach (item 1), with no approval.
   - This undoes the workspace guard in `file-tools.ts`, whose own header says it exists to stop "secrets, other principals' transcripts" leaking to "a prompt-injected owner conversation" (`file-tools.ts:8-11`).
   - For Rift: any file or attachment tool in the toolhost must be scoped to an explicit per-user media prefix, and sending is outward.
3. **Tool output is not treated as untrusted, and owner turns are never tainted.**
   - `wrapUntrusted` is used only for non-owner inbound (`runtime.ts:469`), web_fetch (`core-tools.ts:279`), web_search (`core-tools.ts:376`) and Context.dev (`context/src/tools.ts:56`).
   - Composio results such as Gmail bodies are passed through raw (`packages/apps/src/wrap.ts:65-69`). Desktop screenshots and on-screen text only get a description note (`desktopd.ts:240`).
   - Scheduled jobs run as the owner with every tool (`runtime.ts:497-512`). The shipped daily brief reads mail inside that run (`skills/daily-brief/SKILL.md` "Collect" step 3).
   - `schedule_create` is owner-only but can be called by an injected owner turn, which makes the injection persistent (`core-tools.ts:110-137`).
   - SECURITY.md says wrapping "covers ... emails ... and tool output", so this is a doc/code mismatch.
   - For Rift: keep ADR-0010 §4's taint rule (a turn triggered only by untrusted content cannot reach outward), fence every connector result, and keep routines proposed until confirmed.
4. **Card number and CVC reach the model, transcripts and the audit log.**
   - `payment_status` returns the full PAN, expiry, CVC, name and billing address as tool text (`payments/src/tools.ts:303-322`).
   - The runtime then:
     - sends it to the model provider;
     - persists it in `sessions/<key>.jsonl`, because every non-system message is written (`runtime.ts:213-215`, `1066-1070`);
     - writes the first 300 characters of the result into `audit.jsonl` (`runtime.ts:686-692`, `1195-1199`). At that length, the number, expiry and CVC are almost certainly included **(inferred** from the string layout).
   - `audit_read` can then bring it back into context (`core-tools.ts:236-254`).
   - This contradicts `docs/PAYMENTS.md` ("audit.jsonl ... never holds card data") and SECURITY.md ("never written to disk, the audit log, the journal"). No test covers it: `payments/test/tools.test.ts` uses a fake audit that does not see the runtime's `recordToolCall`.
   - Impact is limited because the card is single-use and amount-locked, but the pattern is exactly what ADR-0017/0018 forbid. Rift should never pass a secret through a tool result; the filler types it in code.
5. **Shared operator credentials inside every tenant VM, on the same uid as the agent's shell (RIFT-1 / D1 class).**
   - The gateway copies one operator `ANTHROPIC_API_KEY`, `COMPOSIO_API_KEY` and `LINK_CLIENT_SECRET` into every user's VM env (`gateway/src/provision.ts:113-127`).
   - The env filter hides these from `bash`'s own environment. But `bash` runs as the same uid as the server, which runs under `setpriv` (`deploy/entrypoint.sh:24`, `Dockerfile.agent:47-52`). So `cat /proc/<server-pid>/environ` and `cat /data/secrets/*` are very likely readable **(inferred**, from standard Linux same-uid `/proc` access, not tested).
   - The Composio user id is the agent's public Inkbox handle (`boot.ts:108`, `208`). A project-level Composio key can open a Tool Router session for **another user's** handle and reach their connected Gmail **(inferred** from the Composio `sessions.create(userId, …)` call shape in `apps/src/composio.ts:175`; not verified against Composio's key scoping).
   - This is the same finding as Rift's 30 Sep audit (Pipedream project token readable in tenant containers). Rift's rules, no shared credentials in any per-user context and tokens resolved server-side, are correct; keep them in ADR-0016 §6 and threat-model T4/T18.
6. **Unauthenticated owner surface next to a browser in the same VM.**
   - Gateway-provisioned agents get no `INSTINCT_CHAT_TOKEN` (absent from `agentEnvFor`, `provision.ts:102-134`).
   - The server binds `0.0.0.0` when Maritime env is present (`server/src/bind.ts:8-12`) and only logs a warning (`server/src/main.ts:38-39`).
   - A plain `/chat` body runs as the owner with all tools (`http.ts:128-139`, `principal.ts:127-129`), and the JSON body is parsed whatever the content type (`http.ts:336-341`). An envelope on `/chat` is trusted without signature checks (`http.ts:168-185`).
   - **Hypothesis:** a page loaded in the desktop Chromium could POST a "simple" request to `http://127.0.0.1:18789/chat` and act as the owner. Whether that works depends on Chromium's private or local network access protections and was not tested.
   - Either way, it shows why Rift's ADR-0018 separate browser VM, the vsock-only box agent (ADR-0016 §7) and turn tokens matter.
7. **No egress control, and `bash` is a real shell.** `curl` and `git` are in the image (`Dockerfile.agent:15`). The SSRF guard covers only `web_fetch`, not `bash`, the desktop browser or `computer_*`. Rift's default-deny egress proxy (ADR-0016 §7) and "no Bash in the CLI allowlist" (§5) are justified.
8. **No proof of phone ownership at signup.** The gateway accepts any E.164 number as the owner's (`validate.ts:47-67`, `server.ts:268-281`). In practice Inkbox's text-first router limits the damage. The gateway also has an optional operator hook, `notifyExisting`, that would send a connect link to a number that never asked; the shipped `gateway/src/main.ts` does not wire it (`server.ts:240-259`). Rift's ADR-0015 (identity only from inbound) is the better rule.
9. **Phone normalization assumes a 10-digit number is US.** It adds `+1` (`core/src/principal.ts:17-22`, `gateway/src/validate.ts:19-24`). An Indian mobile typed without `+91` becomes a US number. Rift must not copy this helper as-is for +65/+91 users; use libphonenumber-style parsing with a region default.
10. **Prompt ordering defeats caching.** Owner details, memory, the setup summary and pending approvals sit before skills, and the whole system message is rebuilt each run (`prompt.ts:61-79`, `runtime.ts:217-224`). Keep Rift's P8 ordering.
11. **Memory has no provenance or forget step.** Any owner-tier turn, including an injected one, can `memory_write` (`core-tools.ts:72-89`). SECURITY.md admits a trusted person "can plant a false fact". The journal uses VM-local dates (`memory.ts:18-23`). Rift's ADR-0008 (sources, status, forget) is the right direction.
12. **Single-process file state.** There is no locking or transactions and approvals are read-modify-write JSON (`approvals.ts:122-132`). The gateway keeps all users' keys in one `users.json`. It is fine for one person and not a base for multi-tenant state. Rift's Postgres/DBOS choice stands.
13. **Small bugs and drift:**
    - The stranger relay cap reuses `conversationsPerDay` instead of its own setting (`runtime.ts:1035-1043`).
    - `allowedMerchants` still matches only `merchantOf` keys, so `payment_request.merchantName` never matches an allow list (`policy.ts:119-127`, `224`). `blockedMerchants` was fixed in `c2e46aa`, but PAYMENTS.md and PERMISSIONS.md still describe the old gap.
    - `REQUIREMENTS.md` MUSTs missing from code: hash-chained audit, injection test suite, quiet hours and a proactive cap in code, "disconnect deletes".
    - The approval-token regex `\b[A-Z0-9]{4}\b` (`approvals.ts:222`) can, rarely, match an ordinary four-letter word that equals the pending token.
14. **Subscription token alias.** `ANTHROPIC_OAUTH_TOKEN` is accepted as a provider key (`boot.ts:365`). Rift must not offer a path that feeds a user's Claude.ai OAuth token into its own harness. That is the route Anthropic forbids (ADR-0005 Context); the box runs the unmodified CLI instead.

---

## 5. Open questions

1. **Inkbox for Rift's email address.** Could Inkbox (or something like it) provide each Rift user a forwarding mailbox for PRD FR-2's "forward to your Rift address", avoiding Gmail restricted scopes before CASA? This needs an ADR (vendor, data location, Limited Use implications) and a check of Inkbox's terms and region.
2. **Maritime as the ADR-0016 fallback.**
   - Does Maritime support running the **unmodified** Claude Code/Codex CLI with a user's own sign-in in `/data`, as Rift's box contract requires? Its docs cited in ADR-0016 suggest Codex `--device-auth` works.
   - What isolation does it offer per VM: egress policy, no public ingress?
   - This repo shows only the custom-image path and an unauthenticated `/chat` inside the VM.
3. **Composio key scoping.** Can a project API key create sessions for arbitrary `userId`s, as §4c-5 infers? This matters for any future Rift connector broker and for threat-model T4.
4. **Codex and Agent Skills.** Does Codex read `SKILL.md` directories the way Claude Code does? If not, Rift's harness must serve skills via `skill_read` to Codex boxes. Also check whether ADR-0016 §5's explicit Claude Code tool allowlist must include Claude Code's skill-loading tool for native `SKILL.md` loading to work. Verify both in the ADR-0016 spike.
5. **Stripe Link Agent Wallet in Singapore and India.** Open Instinct's docs say US and Canada only (`docs/PAYMENTS.md`). Confirm with Stripe before planning PRD VT-8.
6. **Agent-to-agent for households.** Should two connected adults' boxes coordinate through a typed intent protocol (OIP-style), or should all household coordination stay inside Rift's control plane against shared Postgres rows? The second looks simpler for v0 (**inferred**); the first matters only if non-Rift agents must interoperate.
7. **Owner-tier convenience vs safety.** Instinct users praise speed and complain about unapproved actions (`docs/research/INSTINCT.md` §9). Rift's always-ask for outward is safer. Should Rift add grant-like, time-boxed exceptions ("allow Arjun's box to add pickups to the family calendar this week") on the `household-auto` tier, with the same window and expiry semantics as `policy.ts` grants? This is a product decision for Shaurya (DEC-17).
8. **Live takeover.** ADR-0018 lists a live takeover view as "Next". Their human-takeover UX (`request_takeover` plus a viewer link) is what makes logins and 2FA usable without a vault. Should Rift pull it into v1 for OTP/CAPTCHA hand-offs in the browser VM?
