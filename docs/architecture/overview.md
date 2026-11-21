# Rift — System Architecture

> Status: **Proposed** · 2026-10-11 · Owner: Adarsh
> Every structural choice here links to an ADR in [`docs/adr`](../adr/README.md). If this document and an ADR disagree, the ADR wins and this document has a bug.

## 1. Architecture at a glance

Rift is a **thin-client, thick-server** agent system. Channels (WhatsApp in v1; web chat or Telegram later) are thin adapters that turn platform events into normalised messages and render one kind of output. Everything else — triggers, memory, tools, routines, approvals — runs in Rift's **control plane** as **durable workflows on Postgres**. Each household's agents run inside the household's own **box**: a micro-VM running the unmodified Claude Code or Codex CLI, where every member signs in to their own plan in their own folder, over a durable workspace ([ADR-0016](../adr/0016-agent-box-runtime.md) §1a; Boat in v1, self-hosted Firecracker later). The box can act only through Rift's **toolhost** (an MCP server), where credentials and the action policy live. Control-plane compute is stateless; all Rift state lives in Postgres and S3, so any worker can resume any conversation and any box can be rebuilt.

Deployable units:

| Unit | What it does | Tech | ADR |
|---|---|---|---|
| **web** | Portal UI, sign-in, OAuth callbacks, webhook intake (Gmail/Calendar push), shared result pages; hosted on Vercel (`sin1`), reaching Postgres through PgBouncer and KMS through a Vercel OIDC role | Next.js 16.4 (App Router), Better Auth | [0011](../adr/0011-portal-web-app.md), [0031](../adr/0031-portal-on-vercel.md) |
| **gateway** | Owns WhatsApp sessions (Baileys). Receives messages, stores them, enqueues turns; delivers outbound messages from the outbox with ban-safe rate limits | Node 26, Baileys v7 | [0002](../adr/0002-messaging-channel.md) |
| **worker** | Runs durable workflows: turns, routines, connector sync, approvals, memory extraction; uses the **box manager** (`@rift/box-manager`: provision, wake, route, idle-stop household boxes; the portal uses it for plan sign-in) and the Rift-key harness for onboarding and fast tasks | Node 26, DBOS Transact, Vercel AI SDK | [0004](../adr/0004-agent-runtime.md), [0006](../adr/0006-durable-execution.md), [0016](../adr/0016-agent-box-runtime.md) |
| **toolhost** | Rift's MCP server: the only way a box acts. Enforces turn tokens, RLS, action policy and idempotency; holds Google credentials server-side | Node 26, MCP (Streamable HTTP) | [0010](../adr/0010-action-policy-and-approvals.md), [0016](../adr/0016-agent-box-runtime.md) |
| **vault** | Stores logins and personal details encrypted per item under its own KMS key; receives the add-login form directly from the browser (the portal never sees a password); delivers a login only to the browser runner of a live task, for its exact origin; relays a typed login-check code once; keeps the use log | Node 24 (`apps/vault`) | [0017](../adr/0017-vault.md), [0025](../adr/0025-vault-and-school-portal-browser.md) |
| **browser VMs** | One VM per read, created and destroyed by the worker through a second box provider instance (Boat `small`; local processes in development); the runner (`apps/browser`, Playwright) signs in by code with a fixed per-platform reader, blocks other origins, and returns only validated items, never secrets, pages or screenshots | Same provider interface as boxes | [0018](../adr/0018-agent-browser.md), [0025](../adr/0025-vault-and-school-portal-browser.md) |
| **boxes** | One VM per household running the unmodified Claude Code or Codex CLI + a tiny box agent; the durable workspace holds each member's own provider sign-in and folder | v1: Boat sandboxes (ADR-0016 §6a) behind the provider-neutral box manager; later: self-hosted Firecracker + jailer on an EC2 nested-virtualization fleet (§7). Development: one local box agent process per household | [0016](../adr/0016-agent-box-runtime.md) |
| **Postgres** | System of record: users, households, messages, memory (pgvector), routines, approvals, tokens (encrypted), usage; DBOS system tables | Amazon RDS for PostgreSQL | [0007](../adr/0007-data-platform.md) |
| **S3** | Media (voice notes, photos, PDFs), exports | S3 + SSE-KMS | [0007](../adr/0007-data-platform.md) |

## 2. Design principles

Each principle names its source. "Lecture" = Lee Robinson, *How always-on, proactive agents work*, Stanford CS146S, 2026-10-09 (transcribed from the posted video). "Notion" = Rift's own product and engineering records.

| # | Principle | Where it shows up | Source |
|---|---|---|---|
| P1 | **Thin client, thick server.** Channels only translate; one output port (`send_to_user`) that each channel renders richly (buttons, approval cards) or plainly (numbered replies). | Channel adapters, §5 | Lecture (single `send_to_user` tool) |
| P2 | **Durable workflows, not job queues.** A crash mid-turn resumes at the last completed step, never replays sent messages. | DBOS workflows everywhere, ADR-0006 | Lecture (Temporal at xAI) |
| P3 | **Sleep and wake; keep state off the VM.** Boxes sleep or are released when idle and wake in about a second on a trigger; Rift's state lives in Postgres, the user's CLI sign-in in a durable workspace, so any box can be rebuilt. | Stateless worker, boxes, ADR-0004, ADR-0016 | Lecture; Maritime; Cantelop; Notion (OpenClaw restarted per message: 3–25 s) |
| P4 | **Many triggers, one router.** User messages, schedules and connector events all enter one router that dedupes, prioritises and decides whether to bother the user. | Trigger router, §6.3 | Lecture |
| P5 | **User messages pre-empt; bursts batch.** A user message outranks background work; messages arriving within a short window become one turn. | Per-user queue, §6.1 | Lecture |
| P6 | **Cheapest reliable source first.** Conversation → memory → connected data → web → ask the user. | Agent policy prompt + tool order | Lecture |
| P7 | **Keep the main context sparse.** Expensive work (mail triage, brief building, document extraction) runs in sub-workflows that return summaries. | Sub-agent workflows, §6.4 | Lecture |
| P8 | **Cache-stable prompts.** Fixed section order, static tools per release, hashed sections, compaction while the cache is still warm, pre-warm on "typing…". | Context assembly, §7 | Lecture; Anthropic prompt-caching docs |
| P9 | **Layered memory with provenance.** Core profile (always in context), facts with sources and validity, dated logs, scratchpad, searchable source documents. | ADR-0008 | Lecture; Notion DEC-18 |
| P10 | **Untrusted content is data, never instructions.** Emails, forwards and group messages cannot trigger outward actions; every irreversible action needs approval plus an automated review. | ADR-0010 | Lecture (auto review, injection); Notion DEC-17 |
| P11 | **Credentials never enter model context.** Tools resolve tokens server-side by account ID. | Connector layer, ADR-0009 | Lecture; Notion RIFT-1 audit finding |
| P12 | **Every bug becomes an eval.** | ADR-0013 | Lecture (eval flywheel) |
| P13 | **Build for the next model; keep the harness small and swappable.** | Model layer, ADR-0005 | Lecture ("delete the product") |

## 3. System context

```mermaid
flowchart TB
    subgraph People
        U["Rift user<br/>(adult, 18+)"]
        HM["Household member<br/>(second adult)"]
        TP["Third party<br/>(driver, helper)"]
    end

    subgraph Rift["Rift (AWS ap-southeast-1)"]
        SYS["Rift platform"]
        BXS["Box fleet<br/>(one VM per household)"]
    end

    WA["WhatsApp network<br/>(Rift number via linked-device protocol)"]
    G["Google APIs<br/>(OAuth, Gmail, Calendar, Pub/Sub)"]
    LLM["Model providers<br/>(user's own Claude / ChatGPT plan;<br/>Rift keys: OpenRouter, Anthropic API)"]
    STT["Speech-to-text API"]
    TG["Telegram Bot API<br/>(P1 fallback)"]

    U -- "chat: text, voice, photos, PDFs" --> WA
    HM -- "chat" --> WA
    TP -. "only after messaging Rift first" .-> WA
    WA <--> SYS
    U -- "portal (HTTPS)" --> SYS
    SYS <--> G
    SYS <--> BXS
    BXS --> LLM
    SYS --> LLM
    SYS --> STT
    SYS <-.-> TG
```

## 4. Containers

```mermaid
flowchart LR
    subgraph Clients
        WAC["WhatsApp app"]
        BR["Browser"]
    end

    subgraph AWS["AWS rift-prod · ap-southeast-1"]
        ALB["Load balancer (HTTPS)"]
        subgraph ECS["ECS Fargate"]
            WEB["web<br/>Next.js 16.4"]
            GW["gateway<br/>Baileys sessions<br/>(1 task per number shard)"]
            WK["worker × N<br/>DBOS workflows + box manager<br/>+ Rift-key harness"]
            TH["toolhost<br/>Rift MCP server"]
            VLT["vault service"]
        end
        PG[("RDS Postgres<br/>app schema + pgvector<br/>+ DBOS system schema")]
        S3[("S3 media<br/>SSE-KMS")]
        KMS["KMS<br/>(envelope keys)"]
        SM["Secrets Manager"]
        subgraph BXS["Box host fleet · EC2 nested virtualization"]
            BOX["box per household<br/>unmodified Claude Code / Codex<br/>(Firecracker + jailer)"]
            WSP[("workspace cache<br/>(NVMe, synced to S3)")]
            EGP["egress proxy<br/>(SNI allowlist)"]
            BRV["browser VM per task<br/>Chromium + controller"]
        end
    end

    subgraph External
        WAN["WhatsApp servers"]
        GAPI["Google APIs + Pub/Sub"]
        ANT["Anthropic API"]
        OR["OpenRouter"]
        STTX["STT provider"]
        PROV["Anthropic / OpenAI<br/>(user's own plan)"]
    end

    WAC <--> WAN
    WAN <-- "multi-device protocol (WebSocket)" --> GW
    BR --> ALB --> WEB
    GAPI -- "push: Pub/Sub, Calendar channels" --> ALB
    GW -- "store inbound, enqueue turn" --> PG
    PG -- "outbox (LISTEN/NOTIFY)" --> GW
    WEB -- "enqueue via DBOS client, read/write via DAL" --> PG
    WK <--> PG
    WK --> S3
    GW --> S3
    WK --> ANT
    WK --> OR
    WK --> STTX
    WK <--> GAPI
    WEB <--> GAPI
    WK --> KMS
    WEB --> KMS
    GW --> KMS
    WK -- "boxd (mTLS): assign · turn · release" --> BOX
    BOX --- WSP
    WSP <--> S3
    BOX --> EGP
    EGP --> PROV
    EGP -- "MCP + turn token (internal)" --> TH
    TH -- "browser tools" --> BRV
    VLT -- "secret to filler (mTLS)" --> BRV
    BR -- "secure form (single-use link)" --> VLT
    VLT --> KMS
    TH <--> PG
    TH <--> GAPI
    TH --> KMS
    ECS -. "secrets at start" .-> SM
```

**Why boxes are separate from the control plane:** a box runs powerful agents signed in to one household's plans. Keeping it in its own Firecracker micro-VM on dedicated hosts, with egress limited (through the host's proxy) to the provider and the toolhost, means a compromised or confused agent can reach only that user's data, and only through policy-checked tools.

**Why separate services:** the gateway holds long-lived WhatsApp sockets and must run exactly one owner per number (a second socket for the same number gets the session kicked). It deploys and scales differently from the stateless worker and the request/response web tier. Everything else is shared code in the monorepo ([ADR-0003](../adr/0003-monorepo-and-stack.md)).

**Why Postgres for everything:** DBOS checkpoints workflows in Postgres, so jobs, memory, tokens, approvals and usage share one transactional store, one backup and one access model. At beta scale (tens to hundreds of users) this removes Redis, a separate queue and a separate vector database.

## 5. Channel layer

```mermaid
flowchart LR
    subgraph Adapters["Channel adapters (thin)"]
        WAA["WhatsApp (Baileys)"]
        WEBA["Web chat (later)"]
        TGA["Telegram (later)"]
    end
    N["Normalise → InboundEvent<br/>{channel, identity, text, media[], replyTo, groupId?}"]
    R["Trigger router<br/>(dedupe · identify user · priority)"]
    AG["Agent turn workflow"]
    OUT["send_to_user(Message)<br/>{text, choices?, approvalCard?, media?}"]
    REN["Per-channel renderer<br/>(buttons → numbered fallback, length split,<br/>typing indicator, delivery receipts)"]
    OB[("Outbox")]

    WAA --> N
    WEBA --> N
    TGA --> N
    N --> R --> AG --> OUT --> REN --> OB
    OB --> WAA
    OB --> WEBA
    OB --> TGA
```

Rules the channel layer enforces ([ADR-0002](../adr/0002-messaging-channel.md), [ADR-0015](../adr/0015-identity-and-onboarding-linkage.md)):

- **Reply-first.** The Rift number only messages identities that have messaged it first (RIFT-2). Proactive messages go only to users who completed onboarding and opted in to that routine.
- **Ban hygiene.** No always-online presence, no presence heartbeats (RIFT-5), per-number send-rate limits with jitter, warm-up schedule for new numbers, no bulk sends.
- **Groups.** The Rift number joins a family group only after the adder confirms in private, never posts first or proactively into a group, replies only when mentioned or replied to, and every group post is a privately approved outward action.
- **Recovery.** Every user has Google sign-in (required) and so a verified email; during a WhatsApp outage Rift emails users and shows a portal banner. There is no web chat in v1, so a ban is an outage until a new number is warmed; moving to it is always user-initiated (one shared number, no standby).
- **Interactive fallback.** WhatsApp buttons via Baileys are unreliable (RIFT-48 note), so every choice renders as numbered options that also accept free-text replies.
- **Delivery evidence.** An outbound message is `sent` only on a server ack, and `delivered` only on a delivery receipt. Approvals report "sent" only on evidence (story 05).
- **A parent's own WhatsApp is not a channel** ([ADR-0030](../adr/0030-read-own-whatsapp-chats.md)). A parent may link any WhatsApp they have in hand (theirs, a child's, someone else's; several each) as a read-only device and pick groups on each; a child's phone is shared with both parents, children never read. The gateway's `OwnWaManager` holds those sockets behind a facade with no send method, stores picked-group messages in `own_wa_messages` (never `messages`, never a turn, never a box wake), and the model reads them on demand through `whatsapp_chats_read`, fenced as `whatsapp chat` and tainting the turn. Unlink wipes the keys and keeps the messages; delete is separate.

## 6. Runtime flows

### 6.1 Inbound message → reply (one turn)

```mermaid
sequenceDiagram
    autonumber
    participant WA as WhatsApp
    participant GW as gateway
    participant DB as Postgres
    participant WK as worker (DBOS)
    participant LLM as Model API
    participant OB as Outbox

    WA->>GW: message (text / voice / image)
    GW->>DB: insert inbound_message (unique wa_message_id)
    GW->>DB: media to S3, store reference
    GW->>WK: enqueue turn(user, conversation) with dedup id
    Note over WK: per-user queue, concurrency 1<br/>wait up to 2.5 s for more messages (batch)
    WK->>DB: load core profile, summary, recent messages, pending approvals
    WK->>DB: hybrid memory search (pgvector + full text)
    opt voice note or document
        WK->>WK: sub-workflow: transcribe / extract (returns text only)
    end
    loop agent loop (max N steps)
        WK->>LLM: cached prefix + new turn
        LLM-->>WK: tool calls or final message
        WK->>WK: run tools (each a durable step)
    end
    WK->>OB: send_to_user(message) in same transaction as turn record
    OB-->>GW: NOTIFY
    GW->>WA: deliver with rate limit
    WA-->>GW: ack / delivery receipt
    GW->>DB: update delivery status
    WK->>WK: async: extract memories, update usage
```

Notes:
- **Box path (ADR-0016):** for a connected user, the `agent loop` above runs inside their household's box, on their own sign-in (or the plan shared with the household): the worker asks the box manager for the box (starting it if it is stopped), sends the turn prompt to the box agent, and the CLI calls Rift tools through the toolhost; the final reply arrives only via `send_to_user`. Before the user connects a plan, the loop runs in-process on the onboarding model.
- **Box wake-ups (ADR-0027):**
  - The gateway starts the sender's box the moment a message arrives, before storing or gating it, so the cold start (~9 s on Boat) overlaps with the queue and prompt assembly.
  - After its last use, a box stays awake for an adaptive window: 10 min in the family's usual hours or during a conversation, 2 min in other daytime hours, 1 min at night.
  - The fleet's monthly box budget can shorten every window; the daily start limit can lengthen them ([cost-model.md](../engineering/cost-model.md)).
- A new user message arriving mid-turn cancels lower-priority background work for that user and is batched into the next turn ([ADR-0006](../adr/0006-durable-execution.md)).
- Each tool call is a DBOS step, so a crash after a calendar write does not redo it.
- Turn latency budget: ingest < 150 ms, context load < 300 ms, first model token is the dominant cost (Notion's OpenClaw measurements were 3–5 s simple, 16–25 s with email reads — our target is p50 < 4 s for no-tool replies).

### 6.2 Proactive routine (morning brief)

```mermaid
sequenceDiagram
    autonumber
    participant SCH as DBOS scheduler
    participant WK as worker
    participant G as Google APIs
    participant GATE as Notification gate
    participant OB as Outbox

    SCH->>WK: fire routine(user, "morning_brief") at 07:30 Asia/Singapore
    WK->>WK: load routine definition (sources, action, destination)
    par per connected account
        WK->>G: list today's events (incremental sync token)
    and
        WK->>G: changed mail since last brief (if Gmail granted)
    end
    WK->>WK: sub-workflow "brief builder" → structured brief with sources
    WK->>GATE: run outcome: nothing_to_report | result(urgency) | blocked
    alt quiet hours or budget exhausted
        GATE-->>WK: defer to next allowed window
    else allowed
        GATE->>OB: send_to_user(brief)
    end
    WK->>WK: record run, schedule state, usage
```

Routines are rows in `routines`; each maps to one DBOS schedule with the user's IANA time zone (`cronTimezone`) and `automaticBackfill` for missed runs, so a worker outage does not silently skip a brief.

### 6.3 Event trigger (new school email) and the trigger router

```mermaid
sequenceDiagram
    autonumber
    participant G as Gmail (Pub/Sub push)
    participant WEB as web /api/hooks/gmail
    participant WK as worker
    participant R as Trigger router
    participant GATE as Notification gate

    G->>WEB: push {emailAddress, historyId}
    WEB->>WEB: verify Pub/Sub OIDC token
    WEB->>WK: enqueue sync(account, historyId) dedup by account+historyId
    WK->>G: history.list since stored historyId
    WK->>WK: store message metadata + bodies as untrusted source docs
    WK->>R: candidate events (new mail ×3)
    R->>R: classify with small model: ignore / remember / act / notify
    alt remember
        R->>WK: memory extraction (facts with source = email id)
    else act (agreed family event)
        R->>WK: create/update family calendar event (allowed by policy)
    else notify
        R->>GATE: propose message(priority=event)
    end
```

A daily reconciliation job calls `history.list` for every account because push notifications "might be delayed or dropped" (Google). `users.watch` is renewed daily per account.

### 6.4 Approval before an outward action

```mermaid
sequenceDiagram
    autonumber
    participant AG as Agent turn
    participant POL as Action policy
    participant REV as Auto-review (model)
    participant AW as Approval workflow
    participant U as User
    participant X as Target (Gmail / WhatsApp / Calendar)

    AG->>POL: propose action(send_email, account, to, body)
    POL->>POL: read policy descriptor (ADR-0010 §0)
    alt tier = auto (agreed family calendar/reminder)
        POL->>X: execute (durable step, idempotency key)
    else tier = approve
        POL->>REV: check action vs user intent and untrusted inputs
        REV-->>POL: ok / flag with reason
        POL->>AW: start approval(action, preview, expires 24h)
        AW->>U: approval card: account, recipient, exact text<br/>1 Approve · 2 Edit · 3 Cancel
        alt approve
            U->>AW: "1"
            AW->>X: execute once (idempotency key)
            X-->>AW: delivery evidence
            AW->>U: "Sent from priya@… at 09:14"
        else edit
            U->>AW: new text
            AW->>U: updated card
        else cancel or expiry
            AW->>AW: mark cancelled / expired (never sends)
        end
    end
```

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> AutoExecuted: tier auto
    Proposed --> Pending: tier approve
    Pending --> Pending: edit
    Pending --> Approved: user approves
    Pending --> Cancelled: user cancels
    Pending --> Expired: timeout
    Approved --> Executed: delivery evidence
    Approved --> Failed: provider error
    Failed --> Pending: retry offered
    AutoExecuted --> [*]
    Executed --> [*]
    Cancelled --> [*]
    Expired --> [*]
```

The card is the whole ask: in the turn that raised it, `send_to_user` holds a plain message that only says it again ("I've sent you a card… reply yes"), so the person gets one ask, not two. Only a message that points at the card ("card", "above", "reply", "tap", "approve"…) and where every word is the card's own or only about the card is held: one word of news ("also", "can't", "no", "done", "sent it", another time) keeps all of it, and so does a message that never mentions the card ("I've sent it.") or has a negation, even one the card has too ("I won't submit it" after a card saying Otie won't submit anything); the card's own answer phrase ("reply yes or no", "Yes/No") is not a negation. An empty `choices` list counts as a plain message. Only the card's heading counts as its words: not its fixed "Shall I go ahead? Reply yes or no", nor an email or Teams body it quotes, and words that report what happened ("sent", "done", "has", "is") are news even when the card has them, and a card the gateway already failed or blocked doesn't count. The match is a guess on words, so a match is held, not dropped: the tool tells the agent, and it sends the message again with `news: true` if it says anything the card doesn't. Accepted gap: the held text is not kept, so if the guess is wrong and the turn ends before the agent sends it again, that message is lost, and no fallback note goes out because the card counts as the turn's reply (rare: it needs both a false match and no resend).

### 6.5 Connect a Google account from chat

```mermaid
sequenceDiagram
    autonumber
    participant U as User (WhatsApp)
    participant WK as worker
    participant WEB as web
    participant GO as Google OAuth

    U->>WK: "what's on my calendar tomorrow?"
    WK->>WK: no calendar account → create connect intent (user, scopes=calendar, ttl 15 min)
    WK->>U: one link: rift.app/c/{signed-token}
    U->>WEB: open link (phone browser)
    WEB->>WEB: verify token, not expired; refuse a portal session of someone else
    WEB-->>U: confirm page: "Connect to Priya's Otie (WhatsApp …42)", Continue
    U->>WEB: Continue (same-origin POST)
    WEB->>GO: redirect: PKCE, state, access_type=offline, include_granted_scopes, login_hint
    GO-->>WEB: callback code
    WEB->>GO: exchange code → tokens
    WEB->>WEB: encrypt refresh token (KMS envelope), store connected_account(label?)
    WEB->>WK: enqueue initial sync + push watch
    WEB-->>U: "Connected. You can close this page."
    WK->>U: answers the original question
```

The link knows the user, so it needs no Rift login (pattern from Folk, Luzia). Because it is a bearer link, opening it starts nothing: a confirm page names whose Otie it connects to, and only its Continue starts the sign-in (OT-011, [ADR-0019](../adr/0019-app-connectors.md)). Gmail scopes are requested later, only when a mail task needs them ([ADR-0009](../adr/0009-google-integration.md)).

### 6.6 First contact and onboarding link

```mermaid
sequenceDiagram
    autonumber
    participant B as Website
    participant U as User
    participant WA as WhatsApp
    participant GW as gateway
    participant WK as worker

    B->>B: "Say hello" → create web_session with code ABC123
    B->>U: open wa.me/<rift-number>?text=Hi Rift ABC123
    U->>WA: sends prefilled text
    WA->>GW: inbound from +65…
    GW->>WK: enqueue turn
    WK->>WK: phone is proven (user sent it), link code → web_session
    alt not on allowlist
        WK->>U: one reply + waitlist link
    else allowlisted
        WK->>U: welcome + first question (one-tap options)
    end
```

### 6.6a Web sign-up, order D (default entry)

```mermaid
sequenceDiagram
    autonumber
    participant U as User (browser)
    participant WEB as web
    participant GO as Google OAuth
    participant WK as worker
    participant BX as user's box
    participant WA as WhatsApp

    U->>WEB: invite link + "which plan do you have?"
    WEB->>GO: Sign in with Google: openid email profile, PKCE
    GO-->>WEB: code → tokens
    WEB->>WEB: create user (invite check), state plan_pending
    U->>WEB: "Connect Claude" (or ChatGPT, or a shared household plan)
    WEB->>WK: create workspace + box
    WK->>BX: auth start → provider sign-in link
    U->>BX: signs in on the provider's page (code / device code)
    BX-->>WK: signed in, plan type (never tokens)
    WEB->>U: one-line explanation of Calendar and Gmail
    WEB->>GO: incremental: calendar.events (+ gmail.readonly if flag on), offline
    GO-->>WEB: tokens + granted scopes (user may untick)
    WEB->>WK: start first-run read in the user's box + push watches
    WEB->>U: "Say hi on WhatsApp" (wa.me link with one-time code)
    U->>WA: sends prefilled text
    WA->>WK: inbound proves the number → bind to user (account complete)
    WK->>WA: first-run results to confirm + proposed routines
```

### 6.7 Pre-meeting nudge that follows calendar changes

```mermaid
sequenceDiagram
    autonumber
    participant G as Calendar push
    participant WK as worker
    participant WF as Nudge workflow (per event)
    participant U as User

    G->>WK: events changed (account)
    WK->>WK: incremental sync → event E moved to 15:00
    WK->>WF: cancel existing workflow for E (deterministic id)
    WK->>WF: start nudge(E) id = nudge:{account}:{eventId}:{start}
    WF->>WF: durable sleep until 14:45 local
    WF->>WF: re-read event (still exists, still 15:00?)
    WF->>U: "Design review in 15 min · Meet link · 1 Brief me · 2 Push it"
```

## 7. Agent harness and context

For connected users the harness is the provider's own CLI inside the box; Rift controls it through the files it writes into the workspace (`CLAUDE.md` / `AGENTS.md` with sections 1–4 below), the per-turn prompt (sections 7–8), the tool allowlist and the toolhost. The CLI does its own compaction and caching; Rift keeps the stable sections unchanged between releases so the provider's cache stays warm. The in-process harness uses the same section order for Rift-key roles.

```mermaid
flowchart TB
    subgraph Prefix["Cache-stable prefix (changes per release or rarely)"]
        S1["1 · System prompt (versioned, hashed)"]
        S2["2 · Tool definitions (static set per release)"]
        S3["3 · Skills index (names + one line each)"]
        S4["4 · Core profile block (user-editable facts, ≤1.5k tokens)"]
    end
    subgraph Rolling["Rolling (changes per session)"]
        S5["5 · Conversation summary (compaction output)"]
        S6["6 · Recent messages (window)"]
    end
    subgraph Turn["Per turn (never cached)"]
        S7["7 · Turn context: local time, pending approvals,<br/>retrieved memories, untrusted docs in fenced blocks"]
        S8["8 · New user message(s)"]
    end
    S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8
```

- Cache breakpoints after sections 2, 4 and 6. Sections never reorder; an A/B change adds a new hashed section in its slot, it never moves others (Lecture P8).
- **Compaction** runs when the rolling part passes a token threshold *or* when a conversation goes idle while the cache is still warm (cheaper to summarise from cached tokens).
- **Pre-warm:** when WhatsApp reports the user is typing, the worker may issue a cache-warming request for that user's prefix (P1 optimisation, measured before enabling).
- **Tool set (v0)** — served by the **toolhost** to boxes over MCP, and in-process to the Rift-key harness: `send_to_user`, `react_to_message`, `memory_search`, `memory_write`, `memory_forget`, `calendar_list`, `calendar_upsert`, `mail_search`, `mail_read`, `draft_outbound`, `routine_upsert`, `reminder_set`, `list_update`, `note_save`, `log_entry` (meals, workouts, habits), `household_share`, `skill_read`, `web_search` (P1), `vault_list`, `vault_request_add`, and browser tools (`browser_open`, `browser_snapshot`, `browser_screenshot`, `browser_click`, `browser_type`, `browser_select`, `browser_fill_login`, `browser_fill_detail`, `browser_close`; ADR-0018). As built for the MVP (ADR-0025) school portals get no browser tools: `vault_logins` (names only) and `school_portal_read` (code-driven read, approved through the policy). For bookings (ADR-0033) the model drives a browser by refs: `browser_open`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_select`, `browser_back`, `browser_close` (reads, fenced) and `browser_submit` (a card with the site, button and every field; runs after a yes and only on an unchanged page; never payments); no vault fills or screenshots. Web search is built (`web_search`, `web_page`; ADR-0032). Mail alerts and family tasks (ADR-0034): a worker sweep has the toolhost poll each person's mailboxes every 5 minutes (job `mail_alerts`), a one-tool run on their own plan reports mail that needs action as typed slots (`mail_alert`), and code files a family task and messages whoever handles the area; chat tools `task_add`, `tasks_show`, `task_done`, `family_duty_set` and `mail_alerts_setting`. Live pages (ADR-0022, ADR-0024, ADR-0029) have their own tools over the stored page models: `family_week_summary`, `school_summary` and `trip_summary` (outputs fenced as untrusted, they taint the turn), and the internal writers `school_file_items` and `trip_save` (`note.write`; a trip item filed in a tainted turn or a routine run is labelled as mail by code). Nothing on a live page books, pays or messages anyone. About 30 tools: keep descriptions short so they stay in the cached prefix; introduce tool search if definitions exceed ~8k tokens ([ADR-0004](../adr/0004-agent-runtime.md)).
- **Skills** are versioned markdown files in the repo (e.g. `skills/morning-brief.md`, `skills/pickup-coordination.md`), loaded on demand with `skill_read`.
- **Sub-agents** (mail triage, brief builder, document extractor, memory extractor) are separate DBOS workflows with their own small contexts; only their structured result returns to the main turn.
- **Model routing** ([ADR-0005](../adr/0005-model-access-and-routing.md)): the user's own connected Claude Code or Codex account runs their conversation and planning; a small Rift-keyed model handles classification, routing, extraction and auto-review; a cheap OpenRouter model handles onboarding before the user connects. How the user-connected session is hosted and given Rift's tools is pending (ADR-0016); diagrams in this document show the API-key path until then.

## 8. Data model

```mermaid
erDiagram
    USER ||--o{ CHANNEL_IDENTITY : "reached via"
    USER }o--o| HOUSEHOLD : "member of"
    HOUSEHOLD ||--o{ HOUSEHOLD_MEMBER : has
    USER ||--o{ CONNECTED_ACCOUNT : connects
    USER ||--o{ CONVERSATION : has
    CONVERSATION ||--o{ MESSAGE : contains
    MESSAGE ||--o{ MEDIA_OBJECT : attaches
    USER ||--o{ MEMORY_FACT : "owns"
    MEMORY_FACT }o--|| SOURCE_REF : "derived from"
    USER ||--o{ ROUTINE : configures
    ROUTINE ||--o{ ROUTINE_RUN : produces
    USER ||--o{ APPROVAL_REQUEST : reviews
    APPROVAL_REQUEST ||--o| ACTION_EXECUTION : "results in"
    USER ||--o{ OUTBOX_MESSAGE : receives
    USER ||--o{ USAGE_EVENT : incurs
    USER ||--o| OWN_WA_LINK : "links own WhatsApp (ADR-0030)"
    USER ||--o{ OWN_WA_CHAT : "picks groups"
    OWN_WA_CHAT ||--o{ OWN_WA_MESSAGE : "stores (60 days)"
    CONNECTED_ACCOUNT ||--o{ SYNC_STATE : tracks
    USER ||--o{ AUDIT_EVENT : "subject of"

    USER {
        uuid id PK
        text display_name
        text time_zone
        text locale
        text status "invited|onboarding|active|paused|deleted"
        jsonb preferences "quiet hours, brief time, proactivity"
        timestamptz created_at
    }
    CHANNEL_IDENTITY {
        uuid id PK
        uuid user_id FK
        text channel "whatsapp|web|telegram"
        text external_id "E.164 phone or chat id"
        timestamptz verified_at
    }
    HOUSEHOLD {
        uuid id PK
        text name
    }
    HOUSEHOLD_MEMBER {
        uuid household_id FK
        uuid user_id FK
        text role "adult"
    }
    CONNECTED_ACCOUNT {
        uuid id PK
        uuid user_id FK
        text provider "google"
        text email
        text label "personal|work|client"
        text[] scopes
        bytea refresh_token_ct "KMS envelope ciphertext"
        text status "ok|needs_reauth|revoked"
        timestamptz last_sync_at
    }
    MEMORY_FACT {
        uuid id PK
        uuid user_id FK
        text subject
        text statement
        text kind "person|preference|routine|goal|commitment|health|other"
        text status "proposed|inferred|confirmed|corrected|forgotten"
        text visibility "private|household"
        float confidence
        timestamptz valid_from
        timestamptz valid_to
        uuid superseded_by
        vector embedding
    }
    SOURCE_REF {
        uuid id PK
        text source_type "message|email|event|import|user_edit"
        text source_id
        timestamptz observed_at
    }
    ROUTINE {
        uuid id PK
        uuid user_id FK
        text kind "morning_brief|pre_meeting|weekly_review|custom"
        text trigger "cron expr or event filter"
        text time_zone
        jsonb definition "sources, action, destination"
        text status "proposed|active|paused"
    }
    APPROVAL_REQUEST {
        uuid id PK
        uuid user_id FK
        text action_type
        jsonb preview "account, destination, exact content"
        text state "pending|approved|cancelled|expired|executed|failed"
        timestamptz expires_at
    }
    OUTBOX_MESSAGE {
        uuid id PK
        uuid user_id FK
        text channel
        jsonb payload
        text status "queued|sent|delivered|failed"
        text idempotency_key
    }
```

Tenancy and isolation ([ADR-0007](../adr/0007-data-platform.md)):
- Every user-owned table carries `user_id`; Postgres **row-level security** restricts reads to `current_setting('app.user_id')`, with household-visible rows exposed through a policy on `visibility = 'household'` and membership.
- Workers set `app.user_id` per transaction; the migration role is the only role that bypasses RLS.
- OAuth refresh tokens and Baileys auth state are encrypted with per-record data keys wrapped by KMS.
- Source documents (email bodies, forwards) are retained only as long as needed for features and are deletable with the account.
- Live pages (ADR-0022) store their own page models in system-only tables reached through `app_private` functions that check membership on every read: Family Week (`week_*`), School (`school_*`) and Trip (`trips`, `trip_travellers`, `trip_items`; ADR-0029). A trip is family-wide; its booking references show only to parents and whoever filed them.

## 9. Deployment and environments

### 9.0 v1 deployment (budget profile, ADR-0012 / ADR-0016 §6a / ADR-0031)

As built for staging (2026-10-27), and the plan for production: the portal on Vercel, everything else on one EC2 server with Docker Compose. Caddy serves the vault's forms and the tools host on 80/443 (no Cloudflare yet). PgBouncer on 6432 is the portal's only way to the database: TLS with a private CA, `rift_app` only, transaction pooling ([ADR-0031](../adr/0031-portal-on-vercel.md), [deploy/staging/README.md](../../deploy/staging/README.md)).

```mermaid
flowchart LR
    U(["Users: WhatsApp + browser"])
    subgraph VC["Vercel (sin1)"]
        WEB["web (portal + shared pages)<br/>app. · share."]
    end
    subgraph AWS["AWS ap-southeast-1"]
        subgraph S["EC2 (Docker Compose)"]
            CAD["Caddy :443<br/>vault. · tools."]
            PGB["PgBouncer :6432<br/>TLS · rift_app only"]
            WK["worker + box manager"]
            GW["gateway (Baileys)"]
            TH["toolhost"]
            VLT["vault"]
            PG[("Postgres + pgvector")]
        end
        S3[("S3: backups, media, workspaces")]
        KMS["KMS"]
        IAM["IAM role via Vercel OIDC<br/>(2 keys)"]
    end
    subgraph MAR["Boat (managed VMs)"]
        BOX["household boxes<br/>(unmodified Claude Code / Codex)"]
        BRV["browser VMs per task"]
    end
    U -- "HTTPS" --> WEB
    U -- "vault forms" --> CAD
    WEB -- "Postgres (verify-full)" --> PGB --> PG
    WEB -- "POST /portal (signed action)" --> CAD
    WEB -- "sign-in in the box" --> BOX
    WEB -. "OIDC → STS" .-> IAM --> KMS
    CAD --> TH
    CAD --> VLT
    WK -- "provision · wake · turn (concurrency-capped)" --> BOX
    BOX -- "/mcp + turn token via Caddy" --> CAD
    VLT -- "secret to filler" --> BRV
    S --> S3
    S --> KMS
    GW <--> WAN["WhatsApp"]
```

The diagrams in §4 show the target layout once load, uptime or data-region needs justify it.


```mermaid
flowchart TB
    subgraph GH["GitHub"]
        PR["PR → CI (lint, typecheck, test, eval smoke)"]
        MAIN["main → build images"]
    end
    subgraph Dev["Local dev"]
        DC["docker compose: Postgres + pgvector<br/>web · worker · gateway (test number)"]
    end
    subgraph Staging["rift-staging (AWS, ap-southeast-1)"]
        ST["ECS services · RDS · S3<br/>GCP project: rift-dev"]
    end
    subgraph Prod["rift-prod (AWS, ap-southeast-1)"]
        PRD["ECS services · RDS Multi-AZ · S3<br/>GCP project: rift-prod (verified app)"]
    end
    PR --> MAIN --> ST
    ST -- "manual promote via runbook" --> PRD
    DC -. "same images" .- ST
```

- Infrastructure as code in TypeScript (AWS CDK) in `infra/` ([ADR-0012](../adr/0012-hosting-and-environments.md)).
- The gateway runs with `desiredCount = 1` per number shard and a deployment that stops the old task before starting the new one (one socket owner). Worker and web scale horizontally (web on Vercel, ADR-0031).
- Separate Google Cloud projects for dev/staging and prod, so developer logins never consume the production project's 100-user unverified cap.

## 10. Failure modes and how the design handles them

| Failure | Effect | Handling |
|---|---|---|
| Rift number banned or logged out | WhatsApp down for everyone (v1 has one shared number) | Health check alerts; **accepted v1 outage** (no web chat): users are emailed at their Google address and see a portal banner; schedules keep running and queue results; logged-out sessions are re-paired by runbook; if banned, the team gets and warms a new number and users move by messaging it with a code (user-initiated, never number-first) (ADR-0002 §5) |
| Worker crash mid-turn | Turn interrupted | DBOS resumes from last completed step on another worker; tool steps are idempotent |
| Gateway restart | Socket reconnect, possible missed messages | Baileys history sync on reconnect; inbound dedupe on `wa_message_id`; outbox resumes |
| Google token revoked (password change) | Sync fails | `needs_reauth` status; one reconnect prompt in chat; portal shows status (story 12) |
| Push notifications dropped | Stale data | Daily reconciliation sync; "last synced" shown; stale data never presented as fresh |
| Model API outage or rate limit | Slow or no replies | Retries with backoff; fallback model tier for conversation; honest "I'm slow right now" message after 10 s |
| Prompt injection in an email | Attempted unwanted action | Untrusted fencing; no outward action without approval; auto-review flags (ADR-0010) |
| Duplicate inbound events | Double replies | Unique constraint on provider message id; DBOS workflow dedup ids |

## 11. Quality attributes (targets for beta)

| Attribute | Target |
|---|---|
| Reply latency (no tools), in-process or warm box | p50 < 4 s, p95 < 10 s |
| Reply latency when a box must start | p50 < 6 s |
| Reply latency (calendar/mail tools) | p50 < 8 s, p95 < 20 s |
| Reminder punctuality | ≥ 99% within 60 s |
| Availability (worker + gateway, excluding WhatsApp-side bans) | 99.5% monthly |
| Data loss on crash | Zero acknowledged messages lost (RPO 0 for acknowledged writes; RDS PITR) |
| Unauthorised outward actions | 0 |

## 12. Related documents

- Product: [PRD](../product/prd.md)
- Decisions: [ADR index](../adr/README.md)
- Security: [threat model](../security/threat-model.md)
- Engineering: [conventions](../engineering/conventions.md)
- Research: [competitors](../research/competitors.md) · [platform constraints](../research/platform-constraints.md) · [OSS landscape](../research/oss-landscape.md)
