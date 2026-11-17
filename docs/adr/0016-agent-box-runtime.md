# ADR-0016: Run each user's agent in a per-user "box" — unmodified Claude Code / Codex in an ephemeral micro-VM over a durable workspace

- **Status:** Accepted for now (2026-10-12). v1 runs boxes on **Boat** (boat.dev, §6a; Adarsh, 2026-10-12, using the team's credits) with the accepted risks listed there; the self-hosted fleet in §7 is the later target. Provider-terms review (Q1) deferred, not blocking. §1a amended 2026-10-17 (Adarsh): **one box per household**, each member with their own sign-in inside it; needs a DEC entry in the Notion Decisions Log. As built: §8. Box size: dynamic per start (Adarsh, 2026-10-18, Proposed), superseding the fixed `default` of 2026-10-17; needs a DEC entry. Warm window: adaptive per household under a fleet cost cap, and wake on the first message (2026-10-18, Proposed, ADR-0027)
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** implements the 2026-10-11 direction on DEC-2 (users bring their own Claude/Codex plan); to be logged
- **Related:** ADR-0004 (amended by this ADR), ADR-0005, ADR-0006, ADR-0010; reference designs [Maritime](https://maritime.sh/docs/how-it-works) and [Cantelop](https://cantelop.com/guides/claude-code)

## Context

Adarsh decided (2026-10-11) that each user connects their own Claude Code or Codex account through a login link Rift generates, and Rift runs that user's agent on it (ADR-0005). That requires running the **provider's own CLI** per user, signed in as that user, which ADR-0004's "no per-tenant containers" rule did not anticipate.

What the market does (verified 2026-10-11):

| | Maritime | Cantelop |
|---|---|---|
| Unit | One long-lived Firecracker micro-VM per agent/user with a persistent `/data` disk | Ephemeral Firecracker sandbox per **Session**, durable per-user **Workspace** on NFS |
| Idle | Snapshot and sleep; wake in ~1.1–1.4 s | Sandbox released after work; warm pool, ~250 ms start; `keepAliveSeconds` |
| Claude Code | Agent SDK template with `ANTHROPIC_API_KEY` | **Unmodified binary**, user runs `claude auth login`, credentials in `/workspace/.claude` via `CLAUDE_CONFIG_DIR`; app never reads or exports them |
| Codex | `codex login --device-auth`; sign-in stored under `/data/.codex` | Supported |
| Contract | `GET /health`, `POST /chat` (30 s reply budget), `GET /schedules` (platform wakes VM for timers) | Sessions with queue / steer / cancel; MCP servers for tools; `auth.required` event |
| Isolation | VM per agent, encrypted env vars | Firecracker jailer, non-root VMM, per-VM chroot and cgroups, host firewall egress policy, no public ingress, sandbox state destroyed after use |
| Crash rule | — | A turn interrupted by sandbox loss is marked `interrupted` and **not replayed**, because tools may have run |

Anthropic's terms allow a platform to host the **unmodified** Claude Code binary that an end user signs into **through Anthropic's own flow**, provided the platform accepts the Commercial Terms, does not modify the binary or disable its auth methods, and does not "pay for, resell, or intermediate" usage, and never collects, stores or forwards the user's Claude tokens itself. Whether Rift's own orchestration driving that session is covered is not stated (founders' sign-off, Q1).

The lecture's warning applies: do not put the only copy of the agent's state on a VM you cannot rebuild. Durable state must live outside the sandbox.

Firecracker needs KVM. Since Feb 2026, EC2 supports nested virtualization on virtual instances (C8i, M8i, R8i and others, all commercial regions), so self-hosting no longer requires `.metal` instances.

## Decision drivers

1. Run the provider CLI exactly as shipped, signed in by the user through the provider's own flow; Rift never touches those credentials.
2. Strong isolation: a box runs a powerful agent next to one user's data only.
3. Rift's guarantees survive the move: approvals, visible memory, reply-first channels, credentials (Google) server-side.
4. Fast enough to feel like chat (p50 first reply < 6 s including wake).
5. Cost near zero for idle users.
6. Own the data region (Singapore) and the box layer; keep a managed fallback behind the same interface.

## Decision

### 1. Shape: control plane + boxes

```mermaid
flowchart LR
    subgraph CP["Rift control plane (AWS ap-southeast-1)"]
        WK["worker (DBOS)<br/>triggers · turns · approvals · schedules"]
        BM["box manager<br/>provision · wake · route · reap"]
        TH["toolhost<br/>Rift MCP server · policy"]
        VA["vault<br/>(own KMS key)"]
        PG[("Postgres<br/>memory · messages · approvals")]
    end
    subgraph SUB["Box substrate (Firecracker micro-VMs)"]
        subgraph BOX["Box (ephemeral sandbox, one per active user)"]
            BA["box agent<br/>(tiny HTTP server)"]
            CLI["unmodified Claude Code<br/>or Codex CLI"]
        end
        WS[("Durable workspace (per user)<br/>provider sign-in · CLI sessions<br/>· mirrored profile files")]
        BRV["Browser VM<br/>(per task, ADR-0018)"]
    end
    EXT["Google APIs · Composio<br/>(app connectors)"]
    PROV["Anthropic / OpenAI<br/>(user's own plan)"]

    WK --> BM --> BA
    BA --> CLI
    CLI --> PROV
    CLI -- "MCP over HTTPS<br/>scoped turn token" --> TH
    TH --> PG
    TH --> EXT
    TH --> BRV
    VA -- "fills logins" --> BRV
    TH -. "fill request" .-> VA
    BOX --- WS
```

- **Box** = an ephemeral Firecracker micro-VM running the **box agent** (which drives the CLI through Rift's agent-driver package, §2) and the provider CLI. Disposable: rebuilt from the image at any time.
- **Workspace** = the user's durable storage, mounted into whichever box is active: provider sign-in state (`CLAUDE_CONFIG_DIR=/workspace/.claude`, `CODEX_HOME=/workspace/.codex`), CLI session transcripts, and read-only mirrored files Rift writes (core profile, skills). It is never shared between users and never read by Rift code outside the box.
- **Rift's system of record stays in Postgres** (memory facts, messages, approvals, routines). The workspace holds only what the CLI needs; losing it costs the user a re-login and CLI session history, nothing else.
- **Box manager** (in the worker service) provisions one workspace per user, wakes a box on demand, routes turns, keeps a box warm for a short idle window, and reaps it.
- **Toolhost** is Rift's MCP server. It is the **only** way the CLI can act, and the same registry serves the in-process harness (ADR-0004). Tool families:
  - **Native:** `send_to_user`, `react_to_message` (a WhatsApp reaction instead of a text reply; added 2026-10-12, `message.self`), `memory_search/write/forget`, `draft_outbound`, `routine_upsert`, `reminder_set`, `list_update`, `note_save`, `log_entry`, `household_share`, `web_search`.
  - **Google (direct, ADR-0009):** `calendar_*`, `mail_*`.
  - **App connectors (Composio, ADR-0019):** `apps_search`, `apps_execute` for apps the user has connected; Composio's key and the user's connected-account ids stay in the toolhost.
  - **Browser (ADR-0018):** `browser_task_start/act/observe/end`, which drive a separate per-task browser VM; page content returns fenced as untrusted.
  - **Vault (ADR-0017):** `vault_list` (names and sites only) and `vault_fill`, which asks the vault to fill a login into the browser VM; secrets never pass through the toolhost or the model.

  Google tokens, the Composio key and all policy live here. Every tool declares a policy descriptor (ADR-0010), so new tools and new MCP servers plug into the same permission rules.

### 1a. Workspace layout and shared household plans (Adarsh, 2026-10-12)

**One box per household (Adarsh, 2026-10-17, for scale; replaces one workspace per plan).** Every member who connects a plan signs in to their own CLI inside the household's box, in their own sign-in folder (`/workspace/accounts/<user_id>/.claude`, `.codex`). A plan shared with the household (ADR-0005) is just one member's sign-in that other members' turns may use. A user without a household gets one on first sign-in (as on the plan step). Isolation inside the box:
- **Workspace layout (personal or shared):** `/workspace/members/<user_id>/` per member and `/workspace/groups/<group_id>/` per group, each with its own CLI session and its own `CLAUDE.md`/`AGENTS.md`. The workspace root holds no instruction files. A turn runs with its working directory in its own folder and per-turn permission rules deny file tools outside it (including other members' folders, group folders, CLI transcripts and the CLI config directories). Group turns never resume a private session, and vice versa (ADR-0008 Scope).
- The turn token names the member, so the toolhost applies that member's memory, grants and tier; one member can never read another's private memory through tools.
- Sign-in folders (`/workspace/accounts/`) are never readable by any turn's file tools, including the owner's own; a shared plan's sign-in is used by other members' turns, never read by them.
- The spike checks that the CLIs don't load instruction files from parent folders; if they do, member folders move to separate mount points.

### 2. Box contract (Rift's, modelled on Maritime/Cantelop)

| Endpoint (box agent) | Purpose |
|---|---|
| `GET /health` | liveness; no side effects |
| `POST /auth/start {provider}` | run the CLI's own sign-in (`claude auth login` per Cantelop's guide; `codex login --device-auth` per Maritime's docs — verify in spike); return the provider's URL (and one-time code for Codex) |
| `POST /auth/code {code}` | Claude only: pass the code the user copied from Anthropic's page to the CLI's stdin |
| `GET /auth/status` | run `claude auth status` / `codex login status`; returns signed-in yes/no and plan type, **never tokens** |
| `POST /turn {turnId, prompt, mode: queue/steer}` | run one headless CLI turn (Claude Code print mode with streamed JSON output and session resume; `codex app-server` turns with resume) with Rift's system prompt, MCP config and tool allowlist; stream events. Exact flags verified in the spike |
| `POST /cancel {turnId}` | stop the running turn |
| `POST /media/upload?folder&name` (raw body) | added 2026-10-17 (ADR-0014 as built): store a known user's attachment in a turn folder's inbox, from the gateway only |
| `POST /media/transcribe {folder, name}` | added 2026-10-17: transcribe a stored voice note with whisper.cpp, one at a time per box; NDJSON with keep-alives |
| `POST /accounts/remove {account}` | added 2026-10-18 (ADR-0021 as built, leaving a family): stop that member's CLIs and delete their sign-in folder `accounts/<user id>` and own folder `members/<user id>`; a user id only, idempotent; refused (409) on the developer's shared box |
| `POST /review {provider, account, cwd, model?, system, prompt, timeoutMs}` | added 2026-11-12 (ADR-0036, the browsing reviewer on the person's plan): one short model call in its own CLI process beside any running turn, never through the turn queue, in a fresh empty folder the CLI can't write, under a root whose parents only root can write (never the turn folder, never /tmp); fresh session, nothing saved, one turn, no tools, no MCP servers; same account and folder checks as `/turn`; a shared plan's status is checked but never refreshed (stale is `auth_required`); text up to 8 KB each, 1.5 to 8 s for the whole request; plain JSON `{ok: true, text}` or `{ok: false, code}` (`timeout`, `auth_required`, `usage_limit`, `spawn_failed`, `failed`, `busy`, `unavailable`); prompt and answer never logged |

The box agent never reads, logs or returns provider credential files.

### 2a. Agent driver: a trimmed fork of rocky-proxy (decided 2026-10-11)

The box agent drives the CLIs through `packages/agent-driver`, a **fork of the team's rocky-proxy** (Apache-2.0; reuse approved by Adarsh on 2026-10-11, an explicit exception to "no code from earlier projects" in ADR-0003). It keeps the Apache-2.0 headers and adds a NOTICE entry. Research and alternatives: [cli-driver-research.md](../research/cli-driver-research.md).

- **Kept:** `core` (unified event model, process spawning), `claude-cli` (drives the unmodified `claude` binary over stream-json and the control protocol), `codex` (drives `codex app-server` over JSON-RPC: steer, interrupt, resume, device-code sign-in, rate limits).
- **Dropped:** rocky-proxy's `claude` package and `sdk` facade. Both use the Claude Agent SDK, which requires API-key auth for products and cannot run on a user's subscription ([platform-constraints §5](../research/platform-constraints.md)).
- **Alternatives rejected:** T3 Code, `claude-agent-acp`, sandbox-agent and happy all run Claude through the Agent SDK. agentapi is archived and scrapes the terminal. `@openai/codex-sdk` is Codex-only and has no steer, sign-in or rate limits. Patterns are borrowed from T3 Code (app-server crash error, usage limits, NDJSON replay logs) and from codex-acp (crash-recovery supervisor, steering queue).
- **Run model:** one CLI process per turn, resuming the session id stored in Postgres; working directory always `/workspace`; a fresh turn token in the MCP config every turn.
- **Required fixes before use:**
  - Headless Claude sign-in (capture the URL, write the pasted code to stdin).
  - Env built from an allowlist that always strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `CODEX_API_KEY`, so a stray key can't override the user's plan.
  - The Codex stream closes with an error if app-server dies; kill escalation.
  - `turnId` on every event; every turn ends in `result` or `error`.
  - Locked-down flags (max turns, setting sources, Bash/WebFetch/WebSearch denied).
  - An `auth_required` event.
  - Bounded stderr.
  - Cancel through the CLI's interrupt control request; killing the process is only the fallback.
  - Copy no credential handling from T3 Code or sandbox-agent: both manage users' provider sign-in files themselves. Rift uses only the CLIs' own sign-in.
  - CLI versions pinned in the box image, with replay tests.
- **As built (PR #11, 2026-10-12):** turns carry a `cwd` (each member's or group's folder, §1a). Claude runs with `--print`, `--setting-sources project`, a strict `rift`-only MCP config whose turn token sits in a 0600 file (never on argv), and file-tool deny rules for the sign-in folder, token files and other members' folders. Codex sign-in, status and turns all run through `codex app-server` (device-code login via `account/login/start`), not `codex exec`. Steer interrupts the running turn and starts the new one. CLI versions pinned: claude 2.1.296, codex 0.162.1.
- **Latency, measured locally 2026-10-12 (Claude Code 2.1.296, Opus 5.5 on the user's plan):** CLI start-up ≈ 0.5 s per turn, so a persistent CLI process is not worth its complexity; Claude Code's MCP tool search added a model round-trip to every turn and is turned off (`ENABLE_TOOL_SEARCH=false`); queue start ≈ 0.2 s. Replies: ≈ 3.8 s without tools, ≈ 5 s with one tool, ≈ 7 s with two; the rest is the model.
- **Spike (M0):**
  - Claude headless sign-in over pipes vs a pseudo-terminal.
  - Codex per-thread MCP and sandbox config.
  - First-token latency with one process per turn.

### 3. Connecting the user's plan

```mermaid
sequenceDiagram
    autonumber
    participant U as User (WhatsApp)
    participant WK as worker
    participant BM as box manager
    participant BX as box (CLI)
    participant WEB as Rift link page
    participant P as Anthropic / OpenAI

    U->>WK: picks "Connect Claude" (or Codex)
    WK->>BM: ensure workspace + box for user
    BM->>BX: POST /auth/start {claude}
    BX-->>BM: provider sign-in URL (+ code for Codex)
    WK->>U: one signed Rift link
    U->>WEB: open link
    WEB->>U: "Sign in on Claude's page" button (+ Codex code to type)
    U->>P: signs in on the provider's own page
    alt Claude
        P-->>U: shows a one-time code
        U->>WEB: pastes code
        WEB->>BM: code (not stored)
        BM->>BX: POST /auth/code
    end
    BX->>BX: CLI stores sign-in in /workspace (Rift never reads it)
    BM->>BX: GET /auth/status
    BX-->>WK: signed in, plan type
    WK->>U: "Connected. I'll use your Claude plan from now on."
```

**Open — Claude code hand-off (Q1).** Anthropic's Claude Code legal page forbids third parties to "collect, store, or intermediate Claude.ai credentials or session tokens"; the permitted case is the user signing in to the unmodified binary hosted on the platform. The design above relays the one-time code through Rift's link page into the box, which may count as intermediating. Alternative to confirm with Anthropic and in the spike: the page the user pastes into is **served by the box itself**, so the code goes from the user's browser straight to the CLI and never touches the control plane. That needs a narrow exception to §6 ("no inbound except from the box manager"): one signed, single-use URL, valid ~10 minutes, that accepts only `POST /auth/code`. Anthropic's answer, when we revisit, decides between this and the relay. **Build as designed now** with our own driver's sign-in link flow (Adarsh, 2026-10-12); the compliance question is revisited later and does not block development. Codex: device-code sign-in needs the user to enable it in ChatGPT security settings first; OpenAI's "Sign in with ChatGPT" is the sanctioned route for apps.

Before connecting, the user chats on the onboarding model (Rift key, ADR-0005). If a session later reports signed-out (`auth.required`), Rift pauses that user's box turns, answers on the onboarding model, and sends one reconnect link.

### 4. A turn through the box

1. A trigger (message, routine, event) starts a DBOS turn workflow in the control plane, as before (batching, priority, notification gate unchanged).
2. The workflow assembles the **turn prompt** (turn context, retrieved memories, fenced untrusted content) and ensures the box is up (warm, or wake/start ≤ ~1.5 s).
3. Stable context lives in the workspace and stays cache-friendly: Rift writes `CLAUDE.md` / `AGENTS.md` (system rules, core profile, skills index) into the workspace only when they change.
4. The box runs one CLI turn with a **short-lived turn token** (user id, turn id, allowed tool tiers, 10-minute TTL) in its MCP config. Every tool call goes to the toolhost, which enforces RLS, the action policy (ADR-0010) and idempotency; outward actions only create approval cards.
5. The CLI's final answer is delivered only through `send_to_user`; free text outside the tool is ignored.
6. **No replay of box turns.** DBOS re-runs an incomplete step on recovery, so the turn workflow uses two steps: step A records `dispatched` (turn id, box id) and completes; step B calls the box. On recovery, a turn that is `dispatched` but not `completed` is marked `interrupted`, the box is never called again for it, and the user gets a short note; queued work continues. Toolhost calls are idempotent by (turn id, tool call id), so a duplicate call from a retried CLI step does nothing twice.
7. **Groups.** A mention in a family group (ADR-0002 §7) runs in the **mentioning member's** box if they are an active Rift user with a connected plan, with **group-scoped context only** (group memory and the group's messages; never that member's private memory), in the group's own folder and CLI session with file tools confined to it (§1a). If the member is not a Rift user or has no connected plan, Rift posts one canned line ("I can only help people who have set up Rift…") at most once per person per group every 30 days, otherwise stays silent — no model is called (zero Rift tokens, ADR-0005 §0, pre-plan-chat §2).

### 5. CLI configuration (inside the box)

- **The CLIs' own memory is off.** Set Claude Code `autoMemoryEnabled: false` (and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), and keep Codex memories disabled. Lasting memory is written only through the toolhost's `memory_write`, so `memory_forget` reaches everything (DEC-18, [memory-research.md](../research/memory-research.md)). Exact Codex key verified in the spike.

- Claude Code: built-in tools limited to workspace file tools (`Read`, `Glob`, `Grep`, plus `Write`/`Edit` only under `/workspace/notes`); **no `Bash`, no `WebFetch`/`WebSearch`** (web goes through the toolhost's `web_search`); `allowedTools` explicit, no blanket bypass; Claude Code's skill tool allowed so Rift's `skills/<name>/SKILL.md` playbooks (format as in open-instinct) load natively; MCP server `rift` only; `maxTurns` bounded.
- Codex: equivalent: workspace-only sandbox profile, network off except the MCP endpoint, tools via MCP.
  - **As built (2026-10-18, live walkthrough on Boat):** the `rift` server is `required = true` and `default_tools_approval_mode = "approve"`. With `approval_policy = "never"`, Codex 0.162.1 otherwise refuses every MCP tool not marked read-only, so no reply ever reached the user. Codex's own approval is not a second safety layer here: Rift's action policy (ADR-0010) runs in the toolhost for every call and is the only approval. **Reviewer:** this is a security-relevant setting; confirm it, or raise an ADR change. Verified in live run 2 (2026-10-18): Codex called Rift's tools in every turn, and outward actions still made approval cards in the toolhost ([box-manager.md](../engineering/box-manager.md#live-run-2-2026-10-18)).
- Model: the user's plan default, overridable per role by Rift config where the plan allows.

### 6. Isolation (the five boundaries)

| Boundary | Rule |
|---|---|
| Compute | One micro-VM per household (§1a, 2026-10-17); never shared across households |
| Host | Firecracker jailer: non-root VMM, per-VM chroot, cgroups |
| Network | Default-deny egress; allow only the provider API endpoints, the provider auth endpoints, and Rift's toolhost; no inbound except from the box manager |
| Resources | Per-box vCPU/RAM caps; per-user turn rate and wall-clock limits |
| Lifecycle | Box state destroyed after use; only the workspace persists; warm pool boxes are fresh, never recycled |

### 6a. v1 substrate: Boat (decided 2026-10-12, replaces Maritime)

Adarsh chose **Boat** ([boat.dev](https://boat.dev), Dedale AI, YC F26) for v1, using the team's credits; research and pricing in [boat-dev.md](../research/boat-dev.md), comparison in [box-substrate-alternatives.md](../research/box-substrate-alternatives.md). Maritime (decided 2026-10-11) is dropped: US hosting, an awake-machine cap that forces plan upgrades from ~30 users, a 30 s request limit shorter than our turns, and month-long billing for deleted machines.

How Rift uses Boat, behind the same box-manager interface:
- **One Boat machine per household** (§1a), created from Rift's box template (box agent + pinned, unmodified Claude Code and Codex). The workspace lives under `/home/user/workspace`, which Boat keeps across stops; `/workspace` paths in this ADR map there.
- **Browser VMs** (ADR-0018) are separate machines forked from a browser template per task and deleted afterwards.
- Driven through Boat's TypeScript SDK (`@boatdev/sdk`, MIT) from the box manager; schedules stay in Rift's DBOS. Machines are stopped when idle; the box manager **extends the auto-stop deadline on every turn** (exec doesn't).
- **Fresh box:** Boat keeps the disk across stops, so the box manager re-forks from the template on a schedule (and on every image update), carrying over only the workspace folder. **Not built yet; needed before launch** (Adarsh, 2026-10-22). Until it exists, a new template reaches only new households. (Since ADR-0037 the box agent itself updates in place on every wake; only the CLIs and the OS still need this.) Dev moved to `otie-box-v4` on 2026-10-21, and its older test households stay where they are. The re-fork and a live v3 → v4 renewal check must pass before real households would need a template update. The runbook is [box-manager.md](../engineering/box-manager.md), "Template renewal before launch".
- **Never use Boat's "connect subscription" feature** — it stores users' Claude/ChatGPT tokens on Boat's servers. Sign-in happens only inside the box through the CLIs' own flows (§3).
- **Turn off Boat's command monitoring** (it keeps commands and output for 90 days otherwise).
- **Start limits (worst-case protection):** every wake and browser VM counts as a start (Starter plan: 12/min, 60/h, 200/day). The box manager staggers routine pre-wakes over the preceding minutes, rate-limits its own resumes and keeps a concurrency cap; extra turns queue (user messages first) or get a short fast-model reply. Plans are upgraded by a person, never automatically.
- The toolhost is reached over the public internet behind Cloudflare with turn-token auth on every call (ADR-0012).

**Accepted risks (Adarsh, 2026-10-12):**

| Risk | What we do about it |
|---|---|
| **EU hosting** (Germany, Finland, France); no Singapore region | Disclose Boat as a sub-processor with an EU transfer in the privacy notice; measure Singapore–EU latency in the spike; ask Boat for an APAC region |
| **No egress allowlist outside the machine** (public IP, open internet) | Firewall inside the guest (nftables allowlist: provider APIs and auth, toolhost) applied at boot by root; the CLIs and box agent run as an unprivileged user without sudo; inbound closed except the box-manager path; alert if the rules are missing |
| **KVM VM, hypervisor and jailer not documented**; falls back to slower Hetzner VMs under load | Still one VM per workspace, never shared across households; nothing else of Rift's runs there |
| **Young vendor:** SOC 2 in progress, DPA by email, no SLA, liability capped | Get the DPA signed before real users; keep the box-manager interface substrate-neutral so Fly.io (Singapore) or §7 can replace Boat without app changes |
| **Wake is a reboot** ("a few seconds", unpublished) | Measure in the spike; warm the box on "typing…" and before routines (staggered) |
| **Snapshot retention** unclear (docs: life of the sandbox; Terms: ~30 days) | Get it in writing. Postgres is the system of record, so a lost workspace costs the user only a re-login and CLI history; alert on any missing workspace |

**Move off Boat** if the spike fails (sign-in, wake time, firewall), if the DPA can't be signed, or when Singapore hosting is required: Fly.io Machines in Singapore is the fallback, the self-hosted fleet (§7) the target.

### 7. Substrate (later): self-hosted Firecracker on AWS in Singapore

Adarsh chose to build Rift's own micro-VM layer now rather than rent one. The **box manager interface** (`provision`, `wake`, `turn`, `cancel`, `auth*`, `release`, `destroy`, `usage`) stays a Rift-owned abstraction, so a managed provider (Cantelop, E2B, Maritime) remains a fallback if the build slips.

```mermaid
flowchart TB
    subgraph VPC["rift-prod VPC · ap-southeast-1"]
        subgraph CPL["Control plane (ECS)"]
            BM["box manager<br/>(in worker)"]
            TH["toolhost<br/>(internal ALB)"]
        end
        PG[("Postgres<br/>hosts · leases · workspace index")]
        S3W[("S3 workspaces<br/>SSE-KMS, per-user key context")]
        subgraph ASG["Box host fleet: EC2 C8i/M8i with nested virtualization (private subnets)"]
            subgraph H1["Box host"]
                BD["boxd (host daemon)<br/>jailer + Firecracker API"]
                EP["egress proxy<br/>SNI allowlist"]
                NV[("local NVMe<br/>workspace cache")]
                subgraph VM1["micro-VM (user A)"]
                    BA1["box agent (vsock)"]
                    CLI1["Claude Code / Codex"]
                end
                subgraph POOL["warm pool<br/>fresh VMs, placeholder drive"]
                    VP["…"]
                end
            end
        end
    end
    PROV["Anthropic / OpenAI APIs"]

    BM -- "mTLS: start · assign · turn · release" --> BD
    BD -- "vsock" --> BA1
    BD --- NV
    NV <--> S3W
    BM <--> PG
    CLI1 -- "HTTPS via proxy" --> EP
    EP --> PROV
    EP --> TH
```

**Hosts**
- EC2 Auto Scaling group of nested-virtualization instances (C8i/M8i/R8i; supported in all commercial regions since 2026-02) in private subnets of `rift-prod`. AWS recommends bare metal for latency-sensitive nested workloads, so the spike measures both nested (`m8i.4xlarge`) and `.metal`; pick by cost per active box at the latency target.
- Immutable host image (EC2 Image Builder): pinned Firecracker + jailer, guest kernel, box rootfs (box agent + pinned, unmodified Claude Code and Codex CLIs), `boxd`, egress proxy. No SSH; access via SSM only; IMDSv2 with hop limit 1.
- Hosts are cattle: a host is drained and replaced for every image update; boxes are ephemeral, so nothing is lost.

**boxd (host daemon, TypeScript)**
- Talks to the box manager over mTLS; launches each VM through the **jailer** (unique non-root UID/GID, chroot, cgroup v2 CPU/memory/pids limits, seccomp defaults, cgroups v2 required for fast restore).
- Talks to the box agent over **vsock** only — the guest exposes no network ports.
- Reports capacity and health; the box manager places users by free capacity and **workspace affinity** (prefer the host that already caches the user's workspace).

**Workspaces**
- One sparse ext4 image per user (cap 2 GB), cached on host NVMe; the durable copy is in S3 (SSE-KMS, encryption context = user id), written after each completed turn batch (debounced) and on release; host loss costs at most the last few minutes of CLI transcripts, never Rift state.
- Single writer: a Postgres lease (`box_lease`: user, host, vm, state, expires) guarantees one active box per user.
- Rift application code never opens a workspace image; only `boxd` moves it as an opaque blob.

**Warm start**
- Each host keeps a pool of **freshly booted** VMs (box agent idle, CLIs loaded) with a placeholder workspace drive. Assigning a user: fetch/decrypt the workspace image to NVMe if not cached → `PATCH /drives` to the user's image (Firecracker's supported placeholder pattern, before the guest mounts it) → box agent mounts `/workspace` → ready. Target ≤ 1.5 s from assign to ready when cached.
- Pool VMs are never reused after a user; released VMs are destroyed.
- Cloning one memory snapshot into many VMs is **not** used until snapshot uniqueness (RNG/VMGenID) is handled per Firecracker's guidance; a per-user snapshot (pause → snapshot → resume later) is a later optimisation for faster wake.

**Network**
- Each VM gets a tap device; host nftables default-deny; the only reachable address is the host's egress proxy (and nothing in the VPC, no IMDS).
- The egress proxy allows HTTPS by SNI to an explicit list: the Anthropic and OpenAI API and sign-in hosts the CLIs need (exact list from the spike) and the toolhost's internal hostname. Everything else is refused and logged.
- Because boxes run inside the VPC, the **toolhost stays internal** (internal ALB), not public.

**Capacity (beta sizing, to confirm in the spike)**
- Box default 1 vCPU / 1.5 GB RAM (measure CLI memory). One 16 vCPU / 64 GB host ≈ 30 concurrently active boxes with headroom; boxes released after 10 idle minutes. Beta (≤100 users) ≈ 2 hosts + 1 spare across two AZs.

**Schedules stay in the control plane** (DBOS), never inside a box; routines that need the box pre-assign one ~10 s before.

**Build plan for the self-hosted fleet (later; owner: Adarsh)**
1. Spike (1 week): one host, jailer + Firecracker + vsock + egress proxy; Claude Code and Codex sign-in inside a VM; measure boot, assign, first-token latency and memory.
2. `boxd` + box agent + workspace sync + leases; isolation and chaos tests.
3. Fleet (ASG, image pipeline, draining), observability, runbook.
4. Fallback trigger: if steps 1–2 miss the exit criteria by the end of M1, run the same box image on a managed provider behind the same interface.

### 8. As built: the box manager (2026-10-17)

How §1, §1a, §4 and §6a run today. Runbook: [box-manager.md](../engineering/box-manager.md).

**Packages.** Boxes are used by the worker (turns, schedules) and the portal (plan sign-in), so the box manager is a package, not part of the worker:

| Package | What |
|---|---|
| `@rift/box-manager` | Provider-neutral. The `BoxProvider` interface (`create`, `start`, `stop`, `destroy`, `status`, `endpoint`, optional `keepAlive`), the `BoxManager` (one box per household, start on demand, idle stop, wake before disk expiry; destroys only the box of a closed family, ADR-0021 as built 2026-10-18, never otherwise on its own), `SharedBoxes`, and test doubles. No vendor types |
| `@rift/box-provider-local` | Development: one box agent process per household box on this machine |
| `@rift/box-provider-boat` | Vendor code: Boat's REST API v1 |
| `@rift/box-runtime` | Picks the provider from `BOX_MODE` (`shared`, `local`, `boat`), stores boxes in Postgres with envelope-encrypted secrets. Another substrate (Fly.io, §7) is one more provider package and one more case here |

**Data.** `app.boxes` (migrations 0039–0040): one live box per household (`household_id` unique where not `destroyed`), `driver`, the provider's `external_id`, `status` (`new`, `running`, `stopped`, `error`, `destroyed`), `endpoint` (no secrets), `workspace_root`, `last_used_at`, and `secret_envelope`: an `@rift/crypto` envelope bound to the row id holding the box agent's own token (one per box, never global) and any route secret (Boat's `_token`). System-only: RLS forced, no policies, no grants. `box_ensure_mine` and `box_for_turn` act for the current user; `box_get`, `box_save`, `box_touch`, `boxes_idle`, `boxes_stale`, `box_signed_in` are the manager's system paths. `ai_plans.box_id` is superseded by `boxes.household_id` and left unused.

**Routing a turn.** The provider comes first, from `choosePlanProvider` (ADR-0005, choosing between two plans). Then `box_for_turn(provider)`: the member's own connected plan first, else one shared with a household they belong to (ADR-0005). Own plan → the member's household box; shared plan → the box of the household it is shared with. The box agent gets `account` (whose sign-in) and `cwd` (`members/<user_id>` or `groups/<group_id>`), and denies the turn's file tools on `accounts/` and every other member's and group's folder (`TurnRequest.denyPaths` in the driver).

**Codex gap (closed 2026-10-18 by ADR-0026).** Path deny rules exist only in the Claude driver, and Codex's read-only sandbox can read the whole filesystem. Since `otie-box-v3`, each turn's CLI runs as its folder's own Unix user, so the kernel keeps Codex to the asking member's or group's folders. Its shell tool stays off.

**CLI sessions.** A session is keyed by conversation scope, box and sign-in (`me|<box id>|<account>`), because it lives in that sign-in's config folder. A member who moves from the household plan to their own, or a box rebuilt after losing its disk, starts a fresh session instead of resuming one that isn't there.

**Lifecycle.**
- Sign-in (`/onboarding/ai`, `/reconnect`) creates the household box on demand and starts it.
- A turn starts a stopped box (cold start: local ≈ 0.15–0.5 s measured; Boat 7–14 s from resume to the agent answering through the route, median 9 s, measured 2026-10-18) inside the dispatched step, so a lost box is still never called twice.
- The worker's `box-sweep` (every minute) stops each box once its warm window has passed (adaptive since 2026-10-18, "Adaptive warm window" below; the fixed 10 minutes, `IDLE_STOP_MS`, only when no policy is set) and wakes signed-in boxes stopped for 12 days (at most 2 per sweep, to keep Boat's start budget for turns), because Boat deletes a stopped sandbox's disk after 14 days ([pricing](https://docs.boat.dev/pricing.md); this replaces the "≈ 30 days" in the research).
- Nothing destroys a box automatically; `BoxManager.destroy` refuses a box with a plan sign-in unless forced (runbook only).
- Someone leaving the family, or removed from it (ADR-0021 as built, 2026-10-18): the database queues their sign-in in `box_account_removals` in the same transaction. The box manager removes it through `POST /accounts/remove` at once if the box is running (the portal calls `removeSignIns` after the change), else when the box next starts, before anything runs; the sweep retries running boxes first. Removal never starts a box. A closed family's box is left to idle-stop; destroying it is the runbook's.
- Boat's own auto-stop TTL (30 min) is a safety net, pushed back with `PATCH ttlSeconds` on every use, since HTTP traffic doesn't extend it.

**Boat driver (verified against [openapi.yaml](https://boat.dev/openapi.yaml) and docs.boat.dev, 2026-10-17).** `POST /sandboxes` with `from: <template>`, `type`, `noEnv: true`, `monitoring: false`, `ttlSeconds`, and `Idempotency-Key: <box id>`. Then `GET /sandboxes/{id}` until `ready`/`idle`/`running`. The box token goes in via `PUT /files` to `/tmp` plus a root helper run through `POST /commands`; the command text holds no secret. A create or resume checks the token is still there and the agent runs on it (`/etc/rift/box.env` is there and `rift-box` becomes active within 20 s, which allows for an agent still starting after a boot; a helper that wrote the file but failed to restart the agent doesn't count) and installs it again if not, under a lock in the box with the check repeated inside, so two processes creating or waking one box don't both restart the agent: an archived box Boat restores onto another machine gets `/etc` from the template, without the token, so its agent never started and every turn failed `box_unhealthy` (OT-055, 2026-11-07). The manager logs `box_token_reinstalled` when that happens. A resume also checks the template's system files (the agent's and the firewall's units, `/etc/rift/egress-hosts` with the hosts in `BOAT_EGRESS_HOSTS`, `userctl.conf`, Codex's config) with one `test` command, and when any is gone sends `install-units.sh`, the same installer the template's bootstrap runs, and runs it under a lock with the check repeated inside. On 2026-11-08 Boat brought staging boxes back on a new base image without them: the agent's unit was missing, so the token alone didn't bring it back, and the egress firewall was off (OT-056). The manager logs `box_system_repaired`. The same installer writes Claude Code's managed settings (`/etc/claude-code/managed-settings.json`) with `disableRemoteControl: true`: while Remote Control is connected, a session's transcript is stored at Anthropic and listed at claude.ai/code for the signed-in account, so a plan's owner would see the turns of anyone running on it (OT-059, 2026-11-09). The file is in the system-file check, so existing boxes get it on their next wake. **Boundary note (2026-11-08):** `BOAT_EGRESS_HOSTS` (staging: the tools host, from `STAGING_TOOLS_HOST`) lets the provider write a host into a box's allowlist, where before only the template could. It is used only to put back the list the template had; hosts must be plain hostnames, checked at startup, and the provider hosts are always added by the installer. A box Boat says is running but whose agent doesn't answer the warm check also gets a start, so a resume cut short before the token went in is repaired on the next turn instead of failing until the box stops. `POST /host {port: 4900, localhost: true}` gives a token-gated HTTPS route. Every request to that route carries the route token as `Cookie: _port_auth=<token>`. This was fixed 2026-10-18: as `?_token=` Boat redirects, and `fetch` loses the cookie. The token is stored encrypted with the box secrets (`BoxAccess.headers`) and merged in by `boxHeaders()`. Also `/resume`, `/stop`, `PATCH`, and `DELETE` with `X-Ascii-Confirm-Delete`. 402, 429 and 503 map to "capacity". The template is a Boat named snapshot built by `apps/box/deploy/boat/bootstrap.sh`, not a Docker image. Uses REST directly instead of `@boatdev/sdk`: one less dependency, and every call is checked against the spec and tested with a fake.

**Spike (2026-10-18, trial account, signed out, no model turns; details in the [runbook](../engineering/box-manager.md#spike-results-2026-10-18)):**
- **Template.** `otie-box-v1` is a named snapshot of 2.14 GB, built by `bootstrap.sh` in under a minute. A box created from it was `ready` 4.3 s after the create call and answered `/health` through the route at 18.5 s, token install included (one sample).
- **Route auth.** The route forwards `Authorization` and `X-Rift-Box-Token` unchanged. Boat accepts its own route token only as `Cookie: _port_auth=<token>`. A `?_token=` URL answers `302` plus `Set-Cookie`, which `fetch` turns into a `403`, so the driver's first query-parameter route secret did not work. Fixed in `b7a0e5e` (the token goes as the cookie) and verified through the box manager on 2026-10-18.
- **Streams.** A streamed response stayed open through the route for 600 s with a line every 15 s, and for silent gaps of 200, 330 and 900 s.
- **`rift` and `/home/user`.** `rift` can traverse `/home/user` only with `o+x`. Boat restores `/home/user` as `0750` on a deploy from the template, so the agent's unit now sets it before every start.
- **Wake.** Resume to `ready` took 2.0–7.4 s; resume to the first `/health` 200 through the route took 7.0–13.8 s (5 samples, median 9.0 s).
- **Size on resume.** `POST /resume {"type": …}` changes the size of a stopped box; on a running box it answers `409 sandbox_running_stop_first`.
- **Egress.** The firewall rules come back on every boot. Signed out, only `api.anthropic.com` (Claude Code) and `github.com` (Codex at start, refused) were contacted. The `github.com` call was Codex's curated plugin sync. Since `otie-box-v2`, `/etc/codex/config.toml` turns plugins off box-wide (`features.plugins = false`), including for the sign-in and health app-servers that get no per-turn flags, and an app-server start makes no refused connection. Sign-in and turn hosts are still unverified.
- **Template v2 and dynamic sizing end to end (2026-10-18).** `otie-box-v2` (2.14 GB) adds `/metrics`, the 30-day inbox sweep (ADR-0014 §5) and the Codex config. `otie-box-v1` is deleted. Through the box manager on Boat:
  - The first sign-in created a `small` box (`chat`) that answered `/health` through the route in 12.2 s.
  - A voice note for the running box did not resize it.
  - After the idle stop, a cold voice-note start resumed it as `standard` (`transcription`, 16.3 s). A 20 s note then took 8.8 s, with a machine-wide peak of 1.93 GB.
  - After the next idle stop, a plain start came back `small` (`chat`).
  - `/metrics` showed 4.11 GB total on `small` and 8.33 GB on `standard`. `/proc/pressure/memory` and `oom_kill` exist in the Boat guest.

**Separate Unix users per member: built (2026-10-18), see [ADR-0026](0026-separate-system-users-per-member.md).**
- Every member and chat group is a Unix user, and each turn's CLI runs as its folder's user.
- `rift` reaches the root helper `rift-userctl` through one sudoers rule.
- A shared-plan run gets the plan's access token from the helper, never the owner's files.

**Development.**
- `BOX_MODE=local` (the `pnpm dev:up` default) runs one box agent per household under `.box-dev/boxes/<box id>/` on ports 4910–4999, each with its own `HOME`, workspace and sign-ins.
- Checked on macOS 2026-10-17: a fresh account in a fresh box reports Claude and Codex signed out, so the developer's own sign-in (and Keychain) is not inherited.
- People without a household box (seeded simulator users, "Dev: I'm already connected") fall back to the shared box on :4900. `BOX_MODE=shared` puts everyone on that box again.
- `apps/box/Dockerfile` builds the same box image for container runs.

**Media (2026-10-17, ADR-0014 as built).** The box image (Dockerfile and Boat bootstrap) adds:
- whisper.cpp v1.9.5, built from source, with the `small` and `base` models pinned by SHA-256 (about 610 MB);
- ffmpeg;
- poppler-utils, for Claude Code's paged PDF reads.

Attachments land in the turn folder's `inbox/`, so the §1a deny rules keep them away from other members' and groups' turns.

The gateway is now a box client too: it starts the household box to hand over an attachment. It therefore needs the same `BOX_*` settings and box secret key as the worker.

### Box size (decided 2026-10-17; superseded 2026-10-18 by dynamic sizing below)

Household boxes use Boat's **`default`** machine: 4 vCPU, 8 GB RAM, 50 GB disk, about $0.036 an hour, nothing while stopped. Boat has no GPUs. The peak load is the CLIs during a turn plus Whisper `small` (0.8–1.0 GB peak measured on an M2, ADR-0014 as built); `small` (4 GB) is too tight for that. The browser is **not** in this box; it runs in its own per-task VM (ADR-0018, accepted 2026-10-17). Measured on Boat `default` (2026-10-18):
- Boat's own services use 1.0–1.25 GB, leaving about 6.7 GB available.
- Box agent idle: 72–82 MB.
- Signed-out CLI processes: `claude auth status` peak 157 MB; `codex app-server` idle about 137 MB.
- Whisper `small`: a 60 s note in 7–11 s, peak 819 MB.
- The CLIs during a real turn are still unmeasured (that needs a sign-in).

### Dynamic box sizing (Adarsh, 2026-10-18)

- **Status:** Accepted (Adarsh, 2026-10-18; built on `feat/box-sizing`). Supersedes the fixed `default` size above. The idle sweep now skips boxes with a turn, voice note or sign-in in flight, which avoids stopping a long turn midway.
- **Decision:** a box's size is chosen **each time it starts**, from what it is about to do, not fixed. Most households only chat, so most boxes run `small`; voice notes and long jobs get `standard`; `large` only for explicit heavy jobs or a box that keeps running out of memory.

**Size classes (provider-neutral).** `small | standard | large` in `@rift/box-manager` (`sizing.ts`). The manager, the services and the database never name a vendor's machine types (§6a vendor isolation). Each provider maps a class to its own sizes and must give at least the class's memory (4, 8, 16 GB), so usage figures compare across providers.

| Class | Boat type ([machines](https://docs.boat.dev/machines.md), read 2026-10-18) | vCPU / RAM / disk | $/h |
|---|---|---|---|
| `small` | `small` | 2 / 4 GB / 12 GB | 0.018 |
| `standard` | `default` | 4 / 8 GB / 50 GB | 0.036 |
| `large` | `large` (`xlarge` only with `BOAT_LARGE_TYPE=xlarge`) | 8 / 16 GB / 125 GB (xlarge 16 / 32 GB, $0.200/h, $100 plan) | 0.072 |

The local provider ignores the class (a local box is a process).

**Policy** (`chooseBoxClass`, pure, table-tested). Inputs: the caller's hint (`{ needs?, work? }`), household counts from `box_sizing_signals` (members with a connected plan, turns dispatched or running, routines due in 15 minutes, voice notes pending), and the last run's usage from the box agent. In order:
1. `large`: an explicit `needs: large`, or OOM kills at `standard` two runs in a row.
2. `standard`: an explicit `needs: standard`; a long job (`work: long_job`); a voice note to transcribe (this start's or pending in the household); an OOM kill on the last run; last run's peak memory above 60% of `small` (about 2.4 GB); or 3+ signed-in members with more than one turn or routine in flight.
3. `small` otherwise.
4. Clamped to `BOX_MIN_CLASS` / `BOX_MAX_CLASS`. The defaults are `small` / `standard`, because Boat's trial has no `large` until 2026-10-24. Raise the cap to `large` after that.

Thresholds are constants with their reasons in `sizing.ts`.

**Usage.** The box agent's authenticated `GET /metrics` reports machine-wide memory, not the agent's own RSS (the CLIs and whisper-cli are child processes). On Linux this is `MemTotal − MemAvailable` sampled every 5 s and its peak, PSI `some avg10`, and `oom_kill` from `/proc/vmstat`. It also reports what is in flight: open `/turn` streams, queued or running voice notes, and unfinished sign-ins. Counts and bytes only, no PII. The manager reads it before every idle stop, because a resume is a fresh boot and the counters start over. It stores the class, peak bytes, OOM kills and an OOM streak on `app.boxes`.

**Resizing never interrupts work.**
- A stopped box starts at the class the policy picks. This is the normal path: idle stop is unchanged, so the next start re-decides.
- Boat resizes only from stopped ([change size](https://docs.boat.dev/machines/change-size.md)): stop, wait for `archived`, then `POST /resume {type}`.
- A running box is resized only for an **explicit** `needs` above its class, and only if:
  - `/metrics` shows nothing in flight;
  - this process wins `box_claim_resize` (at most one resize per box per 10 minutes, across all processes);
  - the provider is `resizable`.

  Otherwise the job runs at the current size, and the event is logged with `busy`, `rate_limited` or `no_metrics`.
- A voice note (`work: transcription`) sizes a cold start but never stops a warm box. Whisper `small` (about 1 GB) fits in 4 GB when no turn runs. Under memory pressure the box falls back to the `base` model (below 1.5 GB free, ADR-0014 as built), so notes on a busy `small` box may be transcribed less accurately.
- The idle sweep now also leaves a box alone while `/metrics` shows work in flight. Before this, a turn longer than the 10-minute window could be stopped mid-turn, because a turn touches its box only at start and end.
- Remaining race (accepted): a turn from another process that resolved the endpoint just before a resize stop fails with a box error. The 10-minute limit and the explicit-need-only rule keep this rare.

**Boat specifics** (checked against [openapi.yaml](https://boat.dev/openapi.yaml), `ResumeRequest.type` and `Sandbox.type`, 2026-10-18):
- Resume without `type` keeps the current size.
- **Create uses the class's type**, and a create without a class is refused, so nothing is silently `small`. Boat binds `Idempotency-Key` to the request body: "reusing a key with a different body returns `409` `idempotency_key_reused`" (`IdempotencyKey` in openapi.yaml). A retry after a lost create response can carry another class, because the policy may decide differently the second time. On that 409 the driver replays the create under the same key with each other type. The one matching the lost request returns that same sandbox: no second machine, and no extra start. Its real size is read back from `Sandbox.type`, and the next start resizes it.
- A refused type is retried without `type`, so the box keeps its current size and the manager records `provider_kept`. The refusals are:
  - shrinking with `type_too_small` (`small` has a 12 GB disk; boxes created at `default` may not fit);
  - `403 machine_class_plan_required` (xlarge);
  - `trial_machine_class_not_allowed`.
- Any other 409 on resume means it is already waking.
- The size actually applied is read back from `Sandbox.type`.
- Create, fork and resume each count as one start ($20 plan: 12/min, 60/h, 200/day, [limits](https://docs.boat.dev/limits.md)), so a resize costs two Boat calls and one start.
- Memory is not restored on resume.
- Measured in the spike (2026-10-18, [runbook](../engineering/box-manager.md#spike-results-2026-10-18)):
  - Resume with `type` on a stopped box changes the size, both ways. On a running box it answers `409 sandbox_running_stop_first`.
  - Resume with `ttlSeconds` resets the auto-stop deadline.
  - Wake times: resume to `ready` took 2.0–7.4 s. The first `/health` through the route took a median of 9.0 s. The route answers 502 for about 5 s before the agent listens, and the health wait covers it.
  - RAM: Boat's own services use 1.0–1.25 GB, the idle agent about 80 MB, and Whisper `small` peaks at 819 MB (a 60 s clip in about 10 s on 4 threads). A quiet `small` box therefore has about 2.7 GB free.
- When standard capacity runs out, a box can land on an older fallback host at the same price, about 3× slower ([boat-dev.md](../research/boat-dev.md), [pricing](https://docs.boat.dev/pricing.md)). A larger class does not avoid this. `failFast` (503 `no_ready_machine` in about 1.5 s) is not used.

**Records.** `app.boxes.size_class` (last start), `resized_at`, `usage_*`. Every start is also written to `app.box_starts` (driver, class, reason code, resize flag) and logged as a `box_start` JSON line, for cost reporting. No PII. Migrations 0055–0056.

**Callers.**
- `Boxes.forTurn(userId, provider, need?)` and `forSignIn(userId, need?)`. The hint is optional and additive, and `SharedBoxes` ignores it.
- Worker turns pass `chat`, or `routine` for automation runs. An opened turn can carry its own `box` need: long jobs (profile scan, school extraction) set `{ work: "long_job", needs: "standard" }`, or `needs: "large"` when they know they are heavy.
- The gateway passes `transcription` for a message with a voice note.
- Portal sign-in passes `sign_in`.
- The box sweep is unchanged except for the busy check.

**Config.**
- `BOX_MIN_CLASS`, `BOX_MAX_CLASS` (default `small`, `standard`).
- `BOAT_LARGE_TYPE` (`large` or `xlarge`).
- `BOAT_MACHINE_TYPE` is **deprecated**. It is now an override for testing only, pinning every Boat box to one type, and it no longer has a default. Remove it after the Boat spike.

**Cost.** At $0.018/h a `small` box costs half a `default` one. With idle stop, a chatty household stays mostly on `small`, and only voice notes and long jobs pay for `standard`. Measure on Boat before relying on the 60% threshold: how much memory one CLI turn plus Whisper `small` actually uses (spike).

## Consequences

- Positive: users' plans pay for the main agent; Claude or Codex per user; the CLI is untouched; Rift's safety model is enforced in the toolhost, where the model cannot bypass it; boxes are disposable, so OS patches and image upgrades never lose data.
- Negative / accepted risks:
  - Provider-terms risk for Rift orchestrating the hosted CLI (Q1).
  - Plan limits ("ordinary, individual usage"): heavy proactive use may hit limits; Rift must show the plan's own limit messages honestly and decide on fallback (Q1, Q2).
  - Latency: wake + CLI start + model. Mitigated by an adaptive warm window (10 min in the family's active hours, 2 min otherwise, 1 min at night; ADR-0027), a wake on the first message and before routines, and lightweight answers (`fast` role) for trivial acks.
  - Cost of boxes is now per active user; idle users cost ~0.
  - **Google data (Q17, risk accepted by Adarsh 2026-10-11):** Gmail- and Calendar-derived content may enter boxes. Consumer Claude and ChatGPT/Codex plans train on content by default, and Google's User Data Policy forbids transferring Google user data (including derived data) to train AI models beyond that user's own. Mitigations: the connect flow asks the user to turn off training on their plan and shows how; consent text discloses it; the toolhost returns only what a task needs (no bulk mailbox dumps). Residual risk: Google's verification/CASA review may object, or Gmail access may be revoked. Founders' sign-off is part of Q1/Q6-style risk acceptance.
  - Personal data in turn prompts stays in Rift's Singapore region on the box side, but reaches the user's own model provider; disclose in consent.
  - Operating cost: Rift now runs a VM fleet (images, patching, capacity, on-call) — the price of owning the region and the layer.
- **Amends ADR-0004:** the stateless worker and durable workflows remain the control plane; Rift's in-process harness now runs only Rift-key roles (onboarding, fast tasks, fallback). The user's main agent loop runs in the box. "No per-tenant containers" becomes "no per-tenant containers **in the control plane**; per-user micro-VMs only in the box substrate".

## Validation

- Spike exit criteria (self-hosted): box-path p50 first reply < 6 s when the box must start, < 4 s when warm (the in-process path keeps the PRD's < 4 s); two users cannot read each other's workspace; egress outside the allowlist fails; credential files never appear in Rift logs, DB or object storage; a killed box loses no Rift state and replays no tool.
- Revisit: if Anthropic or OpenAI object; if a provider ships an official "use my plan in your app" API for Claude; at ~1k active users (self-host economics).

## References

- [Maritime: how it works](https://maritime.sh/docs/how-it-works) · [Claude Code on Maritime](https://maritime.sh/docs/frameworks/claude-code) · [Codex on Maritime](https://maritime.sh/docs/frameworks/codex) · [Bring your own framework](https://maritime.sh/docs/frameworks/custom) · [End users](https://maritime.sh/docs/sdk/end-users)
- [Cantelop: Host Claude Code for your users](https://cantelop.com/guides/claude-code) · [BYO subscription](https://cantelop.com/blog/hosting-claude-code-bring-your-own-subscription) · [Five boundaries](https://cantelop.com/blog/running-agents-as-untrusted-code)
- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [EC2 nested virtualization](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html) · [Firecracker](https://github.com/firecracker-microvm/firecracker) · [E2B](https://github.com/e2b-dev/E2B)
- Lecture: sleep/wake server and VM; keep the agent's state off the VM, Stanford CS146S, 2026-10-09
