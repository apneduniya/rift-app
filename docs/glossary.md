# Glossary

## Product words (what users see)

Adopted 2026-10-12 (Adarsh) from [naming.md](research/naming.md). Use these in all user-facing copy; never show users "MCP", "agent", "artifact", "recipe", "automation" or "task".

| Users see | Internal name | Meaning |
|---|---|---|
| **Routine** | `routine` (user's copy), `template` (ready-made) | Something Rift does for you again and again, on a schedule or when something happens, and tells you about |
| **Reminder** | `reminder` | A message at a time you chose, with your words, once or repeating |
| **List** · **Note** | `list`, `list_item` · `note` | Something you add to and tick off · something you asked Rift to keep and find later |
| **Update** (names may say *brief*, e.g. "Morning brief") | result document (`ResultDoc`) | What a routine sends you: short bullets, sources, anything needing your OK |
| **Page** | `page` | A private web page Rift makes from a chat or an update; the link expires |
| **Live page** · **Family Week** | `live_pages`, `week_items` | A page with a fixed address (`/p/week`) that only signed-in family members open, kept up to date from everyone's calendars; each item has one owner in their colour (ADR-0022) |
| **School page** | `live_pages` kind `school`, `school_items` | A child's live page (`/p/school/aarav`): due this week, late, tests, forms to sign, grades and school dates, each with its source. Parents see every child's; a child only their own (ADR-0024) |
| **Calendar link** (school) | `school_feeds` | A school calendar address (ICS/webcal) a parent pastes once; Otie reads it every day with no password. Kept sealed; only the site's name is shown |
| **School mail** | `school_mail_seen`, run kind `school_mail` | Guardian summaries, platform notices and newsletters in a parent's own Gmail or Outlook, found by sender and read on that parent's AI plan with one tool: filing school items |
| **Only you can sign** | `school_items.sign_in` | A form only a parent can sign, and where (e.g. Parents Gateway); Otie never signs or submits |
| **Busy** | sharing `busy_free` | What the family sees of an account its owner shares as busy/free: the time, never what it is |
| **Ask someone to take it** · **was Maya's** | `week_handovers` | A handover: the other person is asked in their own chat; their yes makes it theirs, shown as "was Maya's" for a day |
| **What I know about you** | `memory`, `fact`, `procedure` | The facts Rift remembers, each with its source |
| **Asks you first** · **Always OK for …** | `approval_request`, `grant` | Rift checks before anything reaches other people |
| **Do it** · **Draft for me** · **Just tell me** | `mode` | How much a routine may do without you |
| **Otie** | (internal packages stay `@rift/*`) | The product's name since 2026-10-17 (heyotie.com); was Rift |
| **Family** · **Family and access** | `household`, `household_members` | Everyone in one Otie space: one owner (`admin`), any number of co-admins, adults and children, up to 12 with an account (ADR-0021, ADR-0035) |
| **Owner** · **Co-admin** · **Adult** | `member_role` `admin`, `co_admin`, `adult` | The owner (`admin` in the database) started the family or was handed it; co-admins (any number) help run it. Owner and co-admins are the parents: only they invite, remove, change roles and share an AI plan. An adult has their own chat and accounts without the parents' pages (ADR-0035) |
| **Child** · **Child profile** | `member_role` `child`, `child_profile` | A child with a phone (their own chat) · a young child without one, managed by the parents (no sign-in) |
| **Invite** / invite link | `household_invites` | A single-use link (7 days) into a family as co-admin, adult or child; resend makes a new one, revoke ends it |
| **Your colour** | `member_colour` | Each member's colour on Family Week and the family calendar; no two members share one |
| **How Otie talks to you** | `chat_style` | Short and direct, warm, playful, or friendly study buddy (children) |
| **Household** | `household` | Engineering name for a family |
| **Relatives** | tier `relative` | Family outside the household (grandparents, cousins) |
| **Connections** / apps | `connector`, `connected_account` | Accounts and apps Rift can read or use |
| **Your AI plan** | `ai_plan` | The Claude (Anthropic) or ChatGPT (OpenAI) account Rift runs on |

## Engineering terms

| Term | Meaning |
|---|---|
| **Approval card** | A message showing an outward action (account, destination, exact content) with Approve / Edit / Cancel. Nothing outward happens without one (ADR-0010). |
| **Auto-review** | A separate, small-model check of a proposed action against the user's real request, run before approval or auto-execution. |
| **Automation** | Internal umbrella for any unattended run: a routine, or a one-shot job such as the first-run read of Google. Runs on the user's own plan in their box; no Rift-paid fallback (ADR-0005 §0). Never a user-facing word. |
| **Baileys** | Open-source (MIT) TypeScript implementation of WhatsApp's multi-device (linked-device) protocol. Unofficial (ADR-0002). |
| **Box** | An ephemeral Firecracker micro-VM per active user running the unmodified Claude Code or Codex CLI signed in to the user's own plan, plus Rift's tiny box agent (ADR-0016). |
| **Box manager** | Control-plane code that provisions workspaces and wakes, routes, keeps warm and reaps boxes. |
| **Browser VM** | A per-task Firecracker micro-VM with headless Chromium, separate from the agent box, driven through the toolhost; fills secrets by code (ADR-0018). |
| **Brief** | A proactive summary message (morning brief, pre-meeting brief, weekly review). |
| **CASA** | Cloud Application Security Assessment — Google's annual security assessment required for restricted scopes such as `gmail.readonly`. |
| **Capability manifest** | What an automation was approved to do (tools, recipients, sites, calendars, template); runs never exceed it and never stop to ask (ADR-0010 §3). |
| **Channel adapter** | Code that converts a platform's events into Rift's normalised `InboundEvent` and renders `send_to_user` output for that platform. |
| **Compaction** | Summarising older conversation into a shorter summary so the context stays small and cache-friendly. |
| **Core profile** | The small, always-in-context memory block about the user (≤1.5k tokens). |
| **DAL** | Data Access Layer — server-only functions that check the session, set the RLS user, and run queries. |
| **DBOS** | DBOS Transact, an MIT library for durable workflows, queues and schedules stored in Postgres (ADR-0006). |
| **DEC-##** | A row in the Notion Rift Decisions Log. |
| **Durable workflow** | A sequence of steps whose progress is checkpointed, so a crash resumes at the failed step instead of starting over. |
| **Fallback channel** | A channel Rift controls (web chat or Telegram) used if WhatsApp is unavailable. Not in v1. |
| **Household** | Two (or more) adults linked to share children, schedules and tasks, each keeping private data private. |
| **Linked device** | WhatsApp's mechanism for companion devices (WhatsApp Web/Desktop); Baileys acts as one. |
| **Notification gate** | The check every proactive message passes: importance, quiet hours, daily budget, dedupe, batching. |
| **Outbox** | Table of outbound messages written in the same transaction as the turn, delivered by the gateway. |
| **Outward action** | Anything that affects someone other than the user, or changes the user's personal/work commitments. |
| **Relationship tier** | What a person other than the user (or their agent) may ask for or see: household adult, relative, helper, friend, contact, unknown (ADR-0010 §5a). |
| **Restricted scope** | A Google OAuth scope (e.g. `gmail.readonly`, `gmail.modify`) requiring verification and CASA. |
| **RIFT-##** | A ticket on the Notion Rift Build Board. |
| **RLS** | Postgres row-level security, used to enforce per-user and per-household access in the database. |
| **Routine** | The user's copy of a template: schedule in their time zone, mode, on/off; each run ends in an outcome and maybe an update ([updates-and-pages.md](research/updates-and-pages.md)). |
| **Template** | A versioned, ready-made routine definition stored as a repo file (instructions, default trigger, capability manifest, output shape). |
| **Result document** | The one structured output of a routine run or `page_publish`: typed blocks rendered by code to WhatsApp bullets or a web page. |
| **Shard (number shard)** | A Rift WhatsApp number and the users assigned to it, so one ban affects only that shard. |
| **Skill** | A versioned markdown playbook the agent loads on demand (e.g. pickup coordination). |
| **Source document** | Raw content from a connector or forward (email body, circular), stored as untrusted data. |
| **Sub-agent** | A child workflow with its own small context doing expensive work, returning only a structured result. |
| **Toolhost** | Rift's MCP server — the only way a box can act; holds Google credentials and enforces the action policy. |
| **Vault** | Encrypted store of logins and personal details that Rift can use but never read; secrets go in only via the secure form and out only to a browser VM filler (ADR-0017). |
| **Standing grant** | A user permission with a named scope (recipient, site, routine, calendar, task or time window), expiry and revoke, checked by code at execution (ADR-0010). |
| **Taint** | A run that has untrusted content (email body, forward, group message, web page) in context; standing grants for outward actions don't apply to it (ADR-0010 §4). |
| **Turn** | One run of the agent loop in response to a trigger (one or more batched user messages, an event, or a routine). |
| **Workspace** | A user's durable storage mounted into their box: provider sign-in, CLI sessions, Rift-written context files. Never read by Rift code outside the box. |
| **§4.7** | The "AI Providers" section of Meta's Terms for WhatsApp Business Platform, which bans general-purpose AI assistants outside listed countries. |
