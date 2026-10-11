# Permissions: Rift vs other agents

> Status: Current · 2026-10-11 · Compares Rift's current design ([ADR-0010](../adr/0010-action-policy-and-approvals.md), [permissions guide](../product/permissions.md)) with two open-source Instinct clones and seven products. Sources: [approvals-research.md](approvals-research.md) (49 primary sources), [open-instinct-review.md](open-instinct-review.md) + its `docs/PERMISSIONS.md` / `docs/PROTOCOL.md`, [openinstinct-merit-review.md](openinstinct-merit-review.md). "—" = not documented.

Permissions gate everything an agent touches: tools and MCP servers, what reaches the model's context, what other people and other agents may ask for, the browser, credentials, money, and what runs while the user is away. This page compares all of those.

## 1. Side-by-side

| Dimension | **Rift (current)** | open-instinct (OSS) | OpenInstinct (OSS) | Meta Muse | Grok Bot | Claude (Cowork / Code / Chrome) | OpenAI Dots | Town | Instinct |
|---|---|---|---|---|---|---|---|---|---|
| **Who enforces** | Code in the toolhost; model never decides consent | Code guard (`beforeToolCall`) + prompt | Prompt only ("Tools run without a separate Eve approval step") | Separate Sentinel agent, sole authority | Rules + model Auto Review | Mode + per-site/per-task grants + Auto classifier | Rules + Auto-review | Per-tool settings | Terms let it act; safeguards optional |
| **Default posture** | Auto for reads/own stuff; ask first for others | Owner: almost all **yes**; others by tier | Do it unless prompt says ask | "Ask for some actions" | Ask unless a rule allows | Auto (Cowork default) | Per-rule | "Ask before any changes" | Acts |
| **Reads / MCP reads** | Auto | Owner yes | Yes | Auto, asks on "important reads" | Auto | Auto | Auto (read-only research) | Auto | Auto |
| **Writes only affecting the user** (notes, own calendar) | Auto (own calendar: auto + notify, undo) | Yes | Yes | Auto for low risk | Auto unless rule | Auto in Auto mode | Rule-dependent | Asks by default | Auto |
| **Send to others (email/message)** | Ask first (Rift-composed); dictated to known → auto with undo; new recipient → always ask | Owner: **no approval** | No approval (removed 2026-10-02) | Always asks before sending email | Ask (recommended rule) | Asks for "messages sent as you" | Ask or pre-approved | Asks; trusted contacts can allow | Has sent without asking (reported) |
| **Dictated send** | Code checks recipient + text verbatim in user's message | Treated as owner action | — | — | — | — | "Pre-approved" = you asked for that exact action | — | — |
| **Same action again and again** | Standing grants: once · task · person · household · domain · site · routine · calendar · time window; 90-day default | Grants: capability + purpose + time window + max $ | — | Once · task · site · connector · (session, time-bound in blog) | Allow once / Always (saved rule) | Per site; per scheduled task; per connector (org can disable) | Custom rules | Per tool; per session; trusted contacts | — |
| **Automations / scheduled runs** | Confirming a routine pre-authorises its listed actions (after a preview run); outside → ask, expires 2 h or next brief | Scheduled runs **are the owner** (full power) | Scheduled worker: read-only Gmail/Calendar, no messaging; separate report turn decides whether to tell the user | Per scheduled task grants | Saved rules apply; unattended approvals expire ~10 min, never run | Scheduled task: "Run now" then "always allow" → future runs auto-approve; headless runs use a pre-declared allowlist, **everything else denied** | "Assigned recurring tasks can include actions you've authorized" | Per-routine Autonomous / Approval-required / Read-only | — |
| **Out-of-scope action in an unattended run** | Asks and waits (2 h), run may stall | Runs | Can't (tool not present) | Asks | Expires in ~10 min, offers "always allow" | Denied (headless) / stalls (desktop) | Asks / hands off | Routine mode decides | — |
| **Untrusted content (email, web, forwards)** | Taint: standing grants off for outward actions; typed slots only | App output not wrapped; scheduled runs read mail with owner power | "Data, not instructions" preamble | Tainted egress loses auto-allow | Auto Review checks | Auto classifier | Auto-review | Auto-hardening on private data + untrusted input + external send | — |
| **Auto-review role** | Can only downgrade to ask | — | — | Sentinel is the gate | Filter; "Ask first wins" | Blocks; falls back to asking | Can't be overridden | — | — |
| **Browser** | Separate browser VM; logins ask first per site; form submits that send/post ask each; payments never | Owner-only desktop (`computer.use`) | Browser subagent, works in scheduled runs too | Asks on unfamiliar sites / when info shared | "Allow everything in browser" discouraged | Per-site always-allow; still asks for downloads, sensitive info, authorizations | Asks for saved-login use | — | Browses and books |
| **Credentials** | Vault; code fills; model never sees; first use per site asks | — | Vault fill by code, but model-readable snapshots | Hidden from model | Handed to user | Asks for sensitive info | Saved passwords used without exposing | — | Vault |
| **Payments** | Never in v1 (payment links) | Spend policy: per-action $, per-day $, ask-above $, never-without-ask categories | Link card with merchant/amount check; vault cards unbound | Asks; Link / Shop Pay | Handed to user | Prohibited | Handed to user | — | Binding on user |
| **Other people (tiers)** | Household only; others undefined (Q21) | **Six tiers** (owner, partner, family, friend, contact, stranger) × 26 capabilities | — | — | Bots in group chats | — | — | Trusted contacts (recipients only) | "Trusted people" per connection |
| **Agent-to-agent** | None | A2A protocol; typed intents; each side applies its own tiers; declines reported to owner (1/hour) | — | — | Bots coordinate | — | — | — | Agent-to-agent network |
| **Context from other people** | Group: per-participant transcript, lowest trust present | Same + relayed requests labelled "From Jo, relayed by…" ; others see at most a Preferences section of memory | Group messages processed as the user (inferred) | — | Message from another Bot = unattended | — | — | — | — |
| **Impersonation** | Identity = verified WhatsApp number / portal session | Email "from owner" treated as partner-tier, can't approve | Phone sign-in | Approval UI outside chat | — | — | — | — | — |
| **How a "yes" is checked** | Code: verified identity, one open card, action hash, expiry | Token or tight bare-yes rules; carrier channels only; ±5% amount; 15-min retry | — | UI dialog outside conversation | Card | Card | Card | Card | — |
| **Learning** | Offer after 3 unedited approvals / 30 days | — | — | "Learns over time" (undocumented) | Expired card offers a rule | Run now → always allow | Can propose rules | Advice to promote tools | — |
| **Visibility / revoke** | Portal grants ledger, weekly brief, chat commands, pause | `trust_list`, `audit_read` ("what did you do today?") | Traces (with content) | Activity log; allowed sites list | Rules page | Settings per site/task | Activity view | Approvals page | — |

## 2. Where Rift is better

1. **Consent decided by code with an action hash**, not by the model or prompt (vs both clones and Instinct).
2. **Taint rule + typed slots**: only Rift and Muse (and Town's auto-hardening) stop standing permissions when untrusted content is involved; Rift's typed slots keep school-email routines useful anyway.
3. **New email recipient always asks**; dictated sends checked verbatim — no other product documents this precision.
4. **Credentials never reach the model** with a separate browser VM and outgoing-secret blocking (OpenInstinct leaks snapshots; open-instinct returns card numbers).
5. **Plain-language scopes, expiry by default, weekly summary** — most products' "always" never expires.

## 3. Where Rift is worse or missing something

| Gap | Who does it better | Why it matters |
|---|---|---|
| **Unattended automations can stall on a permission** (out-of-scope step asks and waits 2 h) | Claude headless (deny out-of-scope, continue); OpenInstinct (mode-scoped tools + report turn); Grok (expire, offer rule) | An automation that stops for permission defeats the point of automation |
| **No model for other people and other agents** (drivers, helpers, friends, their agents) | open-instinct six tiers × capabilities, A2A with "decline and tell the owner"; Instinct Trusted People | Families coordinate with people outside the household; agent-to-agent is coming |
| **No spend policy** (only "never" in v1) | open-instinct: per-action $, per-day $, ask-above $, never-without-ask categories, grant with max $ | Needed the day cards arrive (wallet partner) |
| **No permission profiles per automation** (only a per-action manifest) | Town: Autonomous / Approval-required / Read-only per routine; OpenInstinct: tool set per mode | Simpler mental model for a 45-year-old |
| **No "session" / "this conversation" grant** | Town session grants; Claude "allow this time"/per conversation | Repeated tool use within one chat still asks once per scope |
| **Context exposure to others not tiered** | open-instinct shows others at most a Preferences section, location exact vs approx by tier | Answers to a partner or agent need graded disclosure (free/busy vs titles) |
| **No "decline and tell the user" rule** for requests from others | open-instinct (rate-limited notice) | Users should know who asked for what |

## 4. Recommended adjustments

> **Outcome (2026-10-11):** 1–4 and 6 adopted into [ADR-0010](../adr/0010-action-policy-and-approvals.md) §2, §3, §5a and [permissions.md](../product/permissions.md); 5 (spend policy) deferred — no payments in this build.

1. **Automations never block.** Adopt Claude's pattern: an automation runs with the **capability manifest** the user approved when creating it (tools, recipients, sites, template). Anything outside it is **not asked mid-run** — the step is **skipped or drafted**, the rest of the run completes, and the run outcome (`blocked` / `result`) carries "1 thing needs your OK: …" with one-tap approve, which also offers to add it to the manifest (Grok's expired-card offer). Replaces the 2-hour wait.
2. **Three automation modes on the routine card** (Town): *Do it* (runs its manifest), *Draft for me* (prepares everything, user sends), *Just tell me* (read-only). Default *Do it* for actions that only touch the user; *Draft for me* for anything to others until the first preview is approved.
3. **Session grant**: "OK for the rest of this chat" (ends after 2 h idle) for repeated tool use in one conversation.
4. **People and agents model (closes Q21):** relationship tiers for non-household people (partner/household, family, friend, helper/driver, contact, unknown) × capabilities (free/busy, propose times, see titles, approximate location, relay a message, book/commit), enforced in the toolhost; others' agents inherit their person's tier; requests from others that are refused are **declined politely and the user is told** (max 1 notice/hour per person); relayed requests are labelled as such; email claiming to be the user never counts as the user.
5. **Spend policy (for when cards arrive):** per-action cap, daily cap, ask-above amount, never-without-ask categories, merchant allow/block lists; grants may carry a max amount.
6. **Context disclosure tiers:** what Rift may reveal about the user to each tier (free/busy vs titles; city vs exact location; preferences section only), applied to answers in groups and to other agents.

## 5. Sources

- Rift: [ADR-0010](../adr/0010-action-policy-and-approvals.md), [permissions.md](../product/permissions.md), [ADR-0002 §7](../adr/0002-messaging-channel.md)
- Products: see [approvals-research.md §4](approvals-research.md) for every URL (Muse, Grok Bot, Dots, Claude, Town, Instinct, Lindy, Pally, Folk, Fo, Martin, Zapia, Poke)
- open-instinct: `docs/PERMISSIONS.md`, `docs/PROTOCOL.md`, `packages/core/src/policy.ts` (MIT) — read 2026-10-11
- OpenInstinct: [openinstinct-merit-review.md](openinstinct-merit-review.md) §2.4–2.7, `agent/lib/mode.ts`, `content/execution-safety.md`
