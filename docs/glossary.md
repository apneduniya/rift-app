# Glossary

| Term | Meaning |
|---|---|
| **Approval card** | A message showing an outward action (account, destination, exact content) with Approve / Edit / Cancel. Nothing outward happens without one (ADR-0010). |
| **Auto-review** | A separate, small-model check of a proposed action against the user's real request, run before approval or auto-execution. |
| **Automation** | A routine or one-shot recipe Rift runs on a trigger (e.g. morning brief, first-run read of Google). Runs on the user's own plan in their box, with Rift's small model as fallback (ADR-0005). |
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
| **Relationship tier** | What a person other than the user (or their agent) may ask for or see: household adult, family, helper, friend, contact, unknown (ADR-0010 §5a). |
| **Restricted scope** | A Google OAuth scope (e.g. `gmail.readonly`, `gmail.modify`) requiring verification and CASA. |
| **RIFT-##** | A ticket on the Notion Rift Build Board. |
| **RLS** | Postgres row-level security, used to enforce per-user and per-household access in the database. |
| **Routine** | A user-confirmed proactive behaviour with a trigger, sources, action, destination and quiet-hour rule. |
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
