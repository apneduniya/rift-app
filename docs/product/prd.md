# Rift — Product Requirements Document (PRD)

> Status: **Draft for review** · Version 0.1 · 2026-10-11
> Product owner: Shaurya (decides product scope) · Tech lead: Adarsh (decides how) · PRD author: drafted with Claude from the sources listed at the end
> Canonical decision record: the Notion **Rift Decisions Log** (`DEC-##`). This PRD cites those IDs and flags where research contradicts them.

## 1. Summary

Rift is a proactive personal agent that lives in WhatsApp. It remembers the context of a person's life, tells them what needs attention, and helps finish the work. It is a **general agent** — it handles everyday tasks the way other personal agents do — built first and foremost for **families**: school logistics, pickups, two parents sharing one view of the household. People talk to one Rift WhatsApp number by text, voice note, photo or forwarded document. A small web portal handles what chat cannot: account connections, memory review, routines, and usage.

Rift is defined by three promises:

1. **It reaches out first, at the right moment** — a morning brief, a pickup clash, a meeting starting in 15 minutes — and stays quiet otherwise.
2. **It never acts on your behalf without showing you exactly what it will do** — sender, recipient, exact text — except for actions you explicitly allowed (agreed family calendar updates and reminders).
3. **You can see and correct everything it remembers**, with the source of each fact.

## 2. Problem

Adults juggling everyday commitments keep their life in fragments: two or three inboxes and calendars (personal, work, client), school emails and circulars, WhatsApp family groups, fitness apps, and separate AI chats that each know a piece of the story. The founders' discovery found concrete versions of this: a parent running separate ChatGPT projects per child; a professional with fragmented fitness apps and work inboxes (Notion Product direction, 4 Oct 2026).

The cost shows up as:

- **Missed or double-booked commitments** — a school event buried in email, a Friday pickup nobody confirmed.
- **Re-triage every morning** — "what changed overnight, what is waiting on whom, what do I do first?"
- **Context that never accumulates** — every AI chat starts from zero; nothing remembers last week's plans, the kids' term schedule, or the project's last three weeks.
- **Coordination overhead between partners** — both parents need one accurate view of the children's schedule without exposing private work details.

Existing tools fail in specific ways (see [competitors](../research/competitors.md)): calendar apps don't read mail or chats; general chatbots don't act proactively; most messaging agents are 1:1 only, can't participate in family groups, and either act without asking or hide what they remember.

## 3. Target users (ICP)

**Primary ICP (closed beta): families** — 35–55-year-old working parents in Singapore (later India) with school-age children, running a household across several accounts, comfortable with WhatsApp but not with "AI setup". **Open sign-up (Adarsh, 2026-10-12; was invite-only, DEC-1):** anyone can start from the website or from a link Rift sends on WhatsApp. Early users still come from founders → friends and family → Singapore expat pilots.

**Design benchmark:** a 45-year-old with no technical knowledge must get through setup with clear hand-holding (Product direction). Never use words like "cron", "CLI" or "OAuth" in the product.

**Age gate:** 18+ only. India's DPDP Act treats anyone under 18 as a child and bars "tracking or behavioural monitoring of children"; Singapore requires parental consent under 13 ([platform constraints §6](../research/platform-constraints.md#6-privacy-law-singapore-pdpa-and-india-dpdp-act-2023-with-the-2025-rules)). Children appear only as *data about* a household (schedules), never as users.

### Personas (fictional, composited from discovery)

| Persona | Situation | Job to be done | First experience |
|---|---|---|---|
| **Priya, 44, Singapore** — consultant, two kids (8, 11), husband travels | School mail on personal Gmail, client work on two work accounts, family WhatsApp group with husband and helper | "Make sure nothing about the kids falls through, without me checking four places." | Keep the family coordinated |
| **Arjun, 47, Singapore** — Priya's husband | Wants one reliable view of who does which pickup; doesn't want Priya's client meetings exposed | "Tell me what I'm on the hook for this week, and confirm with the driver." | Keep the family coordinated (second household member) |
| **Meera, 39, Bengaluru** — founder, heavy calendar | Starts each day re-reading three inboxes | "Tell me what changed overnight and what needs me first." | Start my day |
| **Rahul, 52, Singapore** — father of a teenager, trying to get healthier, books everything last-minute | Notes, reminders and plans scattered across apps | "Remind me, plan it, look it up, keep track of it — just handle it when I text you." | Everyday life (general assistant) |

## 4. Product principles

1. **Useful before configured.** Produce a useful result after ~3 messages with nothing connected (market benchmark: Instinct, Folk). Ask for Google only when a task needs it, via one link in chat.
2. **Ask when it matters, once.** Reading, notes, reminders and the user's own calendar just happen. Things the user dictated, set up as a routine, or already allowed for that person or site go ahead. Everything else that reaches other people asks — once, with an offer to remember the answer. Payments, deletes and account changes never happen automatically. Expiry never defaults to "send" (ADR-0010; revises DEC-17).
3. **Memory is visible and correctable.** Every remembered fact has a source, a date, and a confirmed/inferred flag. Correct once; forget means forget (DEC-18).
4. **Proactive, not noisy.** Every proactive message must pass a "would a good assistant interrupt for this?" gate, with quiet hours and a daily budget.
5. **Honest status.** Never say "sent" without delivery evidence; show stale data as stale; never invent usage numbers (DEC-20, story 12).
6. **Least access first.** Narrowest Google scopes for the task at hand; incremental consent.
7. **WhatsApp is the daily surface; the portal is for controls** (Product direction).

## 5. Solution overview

```mermaid
flowchart LR
    U(["Person on WhatsApp"]) -- "text · voice · photo · forward" --> R["Rift number"]
    R --> A["Rift agent<br/>(memory + tools + routines)"]
    A -- "brief · nudge · approval card · answer" --> R
    A <--> G["Connected Google accounts<br/>(Gmail, Calendar)"]
    A <--> M[("Rift memory<br/>(visible, sourced)")]
    P["Web portal"] -- "connections · permissions · routines · usage" --> A
    H(["Partner in same household"]) -- "own WhatsApp chat" --> R
    FG(["Family WhatsApp group"]) -. "Rift added as member, replies on mention (P1)" .-> R
```

The system architecture is in [architecture/overview.md](../architecture/overview.md). The channel decision (Baileys on a Rift-owned number; WhatsApp is the only chat channel in v1) is [ADR-0002](../adr/0002-messaging-channel.md).

## 6. Experiences and requirements (v0)

**Scope (clarified 2026-10-11):** Rift is a general agent from v0 — it does the everyday tasks any personal agent does — and the **ICP and feature focus are families**. Family coordination gets the deepest, P0 features; general everyday help is P0 in breadth; work features follow. Lifestyle tracking (meals, workouts, habits) is one example of everyday help, not a separate pillar.

Priority key: **P0** = required for closed-beta go-live · **P1** = during beta · **P2** = later.

### 6.1 Onboarding — first message to first useful result

Benchmarks from the Notion onboarding work and the 5 Oct sync (≤10 screens, one-tap answers, memory import moved to the portal, mascot not P0).

| # | Requirement | Pri |
|---|---|---|
| ON-0 | **Onboarding (Adarsh, 2026-10-12):** (1) **You:** first name, then "Continue with Google" (sign-in only) or "Use email instead"; (2) **Connect your AI:** Anthropic (Claude) and/or OpenAI (ChatGPT), at least one; (3) **Connect apps (optional, skippable):** a short recommended list, Google Calendar and Gmail first ([apps-step.md](../research/apps-step.md)); (4) **Say hi on WhatsApp** with the prefilled code. People who message Rift first get the setup link from the fixed setup script (no model). | P0 |
| ON-1 | Entry from a WhatsApp message to the Rift number, or a website "say hello" that opens WhatsApp with a prefilled text containing a one-time code (no QR trap on phones). The code links the web session to the phone number. WhatsApp-first users connect Google from a link in chat (ON-6). | P0 |
| ON-2 | Phone ownership is proven only by a message the user sends from their WhatsApp. Rift never initiates a chat with a number that has not messaged it first (RIFT-2, ban hygiene). | P0 |
| ON-3 | ~~Allowlist~~ **No invite list** (Adarsh, 2026-10-12). Anyone who messages Rift gets the fixed setup script with the setup link; nothing is stored about them until they sign up. | P0 |
| ON-4 | Short adaptive interview with one-tap answers (WhatsApp buttons, numbered-reply fallback): what to take off your plate; what a usual day looks like; time zone; when and how to check in (quiet hours, morning-brief time); what Rift may do without asking. "Tell you later" is always valid. Never re-ask a confirmed fact. | P0 |
| ON-5 | A useful result before any connection — e.g. turn "Ava has swim Fridays 4pm, Leo has chess Tuesdays" into confirmed reminders. | P0 |
| ON-5a | **Connect your AI plan — required (Adarsh, 2026-10-12):** no one uses Rift without a connected Claude or ChatGPT/Codex plan — their own, or a household member's plan shared with them (ADR-0005); where it sits in the flow is decided with the onboarding order ([byo-plan-onboarding.md](../research/byo-plan-onboarding.md)). Includes a plain-language tip on turning off training in the user's Claude/ChatGPT settings. Rift sends one link to sign in to the user's own Claude or ChatGPT/Codex account on the provider's own page (Claude: copy the code back; Codex: type the shown code). Until then Rift only guides setup on its onboarding model. Plain words: "Connect your Claude or ChatGPT plan so I can do more for you." If the plan signs out later, one reconnect link (ADR-0016). | P0 |
| ON-6 | WhatsApp-first users, and extra accounts: connect Google from a single signed link in chat that opens Google consent directly, asking the same day-one scopes as sign-up; multiple accounts each labelled (personal / work / client). | P0 |
| ON-7 | End onboarding by proposing 1–2 routines matched to the chosen job (e.g. morning brief, Friday pickup check). Nothing runs until confirmed (RIFT-39). | P0 |
| ON-8 | Save progress at every step; resume from where the person left off, in chat or via a secure portal link. | P0 |
| ON-8b | Optional "Bring your logins" step on the first portal visit: import a password-manager export (VT-7a) or skip. | P1 |
| ON-8a | Onboarding is complete when the user has a verified WhatsApp number (reverse OTP) and a sign-in method (Google or email) and at least one connected AI plan. Google data is optional (ADR-0009). | P0 |
| ON-9 | Name the assistant (default name TBD; "Otie" is a working name). Avatar/mascot choice. | P2 |
| ON-10 | Bring context from ChatGPT/Claude via a guided summary (copy a prompt, paste the result), reviewed fact-by-fact before retention; in the portal, not in onboarding. Imported facts never activate routines or permissions. | P1 |

#### 6.1a First run from Google (brief: "First run: Rift learns from Google, then proposes the first tasks", Oct 2026)

After the user connects Google, Rift reads in the background, shows what it learned, and proposes first tasks — the user types almost nothing. Speed from Fo, reasons from Town.

| # | Requirement | Pri |
|---|---|---|
| FR-1 | The first read is an **automation** (one-shot recipe) that starts the moment a Google account connects — for Google sign-up, during sign-up itself, runs in the background, and never makes the user wait; results go to the portal **and** WhatsApp. | P0 |
| FR-2 | Read scope v1: the last 90 days of Calendar and Gmail, senders and subjects first, then full text of a small number of relevant emails. **Calendar part ships first; Gmail part needs Google verification + CASA beyond 100 accounts (§9)**; until then, forwarding to the user's Rift address is the no-scope alternative. | P0 calendar / P1 mail |
| FR-3 | "Is this right?" screen and chat message: each fact shows its source; facts are **proposed** until the user confirms; uncertain facts start switched off. | P0 |
| FR-4 | Show the base: number of emails and events read and the period. | P0 |
| FR-5 | Propose three tasks and two routines, each with a one-line reason from the mail or calendar; only things Rift can do now with the access it has; one tap to start; a proposal never sends, books or pays. | P0 |
| FR-6 | Never guess about health, money, religion or family problems. | P0 |
| FR-7 | Little data: say so plainly, show what was read, ask up to four questions. Read failed / Google not connected / "everything is wrong" each have a path. | P0 |
| FR-8 | The six onboarding questions stay but shrink: ask only what Google did not answer. | P0 |
| FR-9 | Nightly re-read and new daily proposals (remove with a reason); a "what Rift knows" page with a change history. | P2 (Next) |

### 6.2 Keep the family coordinated (focus)

| # | Requirement | Pri |
|---|---|---|
| FM-1 | Household: two adults linked to one household with shared children, schedule and tasks. Each adult's private memory, mail and work calendar stay private; shared views show free/busy, not titles, unless shared explicitly (DEC-17). | P0 |
| FM-2 | Forwarded photos, PDFs and voice notes (school circulars, sports schedules) become proposed events, reminders and tasks, confirmed by the parent. | P0 |
| FM-3 | School mail and calendar ingestion from connected accounts into family events and reminders. Agreed family events update automatically; anything else asks first. | P1 (needs Gmail verification — §9) |
| FM-4 | Pickup coordination: who does which pickup, conflicts flagged to both parents, confirmation from the other parent. | P0 |
| FM-5 | Messaging a third party (driver, helper) only within ban-safe rules: the third party has messaged Rift first, or Rift drafts and the parent sends it (RIFT-31 spike decides). | P1 |
| FM-6 | Rift's number added to an existing family WhatsApp group as a member (RIFT-38; groups ON in v1 per the 6 Oct decisions): stays only after the adder's private yes; never posts first or proactively into the group; replies only when mentioned or replied to; anything it would post is approved privately by the requesting member; group memory holds only what the group said (Pally's model). No personal linking needed. | P1 |
| FM-7 | Read the user's *own* existing groups and chats and reply from their own number via a linked device (DEC-16). | P2 (M5) |

### 6.3 Everyday life (general assistant)

Rift handles the everyday asks people send any personal agent, using memory and connected accounts where they help. These are P0 in breadth but kept simple.

| # | Requirement | Pri |
|---|---|---|
| GN-1 | Answer questions and help think things through (plans, comparisons, explanations), using what Rift knows about the user where relevant. | P0 |
| GN-2 | Reminders, to-dos and lists from natural language ("remind me Sunday 8pm to pay the maid", "add milk and eggs"), one-off and recurring. | P0 |
| GN-3 | Notes and "remember this" (where the car is parked, a gift idea, a passport expiry), retrievable later in plain words. | P0 |
| GN-4 | Plan and draft: trip outlines, weekend plans, message or email drafts (sending is always approval-gated). A trip lives on the family's Trip page (`/p/trip/<id>`, ADR-0029), filled from booking mail and chat; Otie doesn't book travel or pay in v1. | P0 |
| GN-5 | Look things up on the web and cite sources. | P1 |
| GN-6 | Lifestyle tracking by photo, voice or text — e.g. a meal photo (estimates labelled as estimates, at most one clarifying question), a workout, a habit — with dated entries that can be corrected; missing logs are never treated as zero. | P1 |
| GN-7 | Weekly review of anything the user asked Rift to track, in plain words. | P1 |
| GN-8 | Wearable and health-app data, when connected and current; stale data never becomes today's advice. No medical advice. | P2 |

### 6.4 Start my day (work)

| # | Requirement | Pri |
|---|---|---|
| WK-1 | Morning brief at the user's chosen local time: today's events across all connected calendars, what changed overnight, what needs the user, what is waiting on others, one suggested next action. Each item cites its source. | P0 (calendar part) / P1 (mail part, after Gmail verification — §9) |
| WK-2 | Pre-meeting nudge 15 minutes before each event: title, time, meeting link, with "Brief me" and "Push it" options; works across multiple accounts; can be switched off (RIFT-48). | P1 |
| WK-3 | "Brief me" builds a short brief on attendees, agenda and related recent mail. | P1 |
| WK-4 | Project recall: "what happened on the Acme proposal in the last three weeks?" from mail and chat history Rift can access. | P2 |
| WK-5 | Draft replies the user owes, shown with sending account, recipient and exact text; send only on approval. | P1 |

### 6.5 Memory

| # | Requirement | Pri |
|---|---|---|
| MM-1 | Rift remembers people, places, routines, preferences, goals and commitments, each with source (message, email, event, import), date, and confirmed/inferred status. | P0 |
| MM-2 | In chat: "what do you know about Leo?", "what do you know about me?", "forget that", "that's wrong — it's Thursdays" work, and corrections apply to all future answers. **Chat is the only place to review and correct memory in v1.** | P0 |
| MM-3 | Portal: **import memories only** (upload, e.g. from ChatGPT or Claude); the imported facts are confirmed in chat. Viewing, correcting, updating or exporting memory is **not** in the portal (Adarsh, 2026-10-12); corrections happen in chat (MM-2). | P1 |
| MM-4 | Household visibility per fact: private (default) or shared with household. Health and work details are never auto-shared. | P0 |
| MM-5 | Relationship map view (exploration, not a requirement for a graph engine). | P2 |

### 6.6 Routines and proactivity

| # | Requirement | Pri |
|---|---|---|
| RT-1 | Routines have a trigger (time in the user's zone, or an event like "new school email"), the information used, the exact action, the destination, and quiet-hour behaviour — all shown before confirmation. | P0 |
| RT-2 | Create, pause, edit and delete routines in chat; same in the portal (RIFT-44). | P0 chat / P1 portal |
| RT-3 | A proactive-message gate: importance check, quiet hours, a daily proactive budget, dedupe, and "batch into the next brief" when not urgent. | P0 |
| RT-4 | Mail alerts (ADR-0034, Adarsh 2026-11-02): Otie checks every connected mailbox, work ones included, every 5 minutes; an email that needs someone (a bill, form, appointment, travel change, work request) becomes a task on the family's task list and a message to whoever handles that area (set by a parent), within about 5 minutes when urgent and an hour otherwise, after quiet hours; work mailboxes stay with their owner. To be logged in Notion. | P0 |
| RT-4 | Reminders fire on time (target: within 60 s of the scheduled time, p99). | P0 |

### 6.7 Approvals and actions

| # | Requirement | Pri |
|---|---|---|
| AP-1 | Outward actions follow the default matrix in ADR-0010 §1: auto for reads, internal changes and the user's own calendar; auto for sends the user dictated to known recipients (short undo-send); ask first, then a standing grant, for invites, messages to known people, saved logins and no-payment bookings; ask each for new email recipients and Rift-composed emails without a grant; never for payments, deletes and account changes. An approval card shows action, account, destination, exact content; options Approve once / Always OK for {named scope} / Edit / Cancel. | P0 |
| AP-2 | Chat approvals expire after 24 h and never send. **Automations never wait for permission:** an out-of-scope step is drafted or skipped, the run finishes, and its result lists "needs your OK" items with Approve / Always allow for this routine / Skip. | P0 |
| AP-3 | Standing grants (per recipient, site, routine, calendar, task, or time-bound), named in plain words, expiring (90 days default) and revocable; confirming a routine grants exactly the actions it lists (first run as preview). After 3 unedited approvals of the same kind in 30 days Rift offers a grant — it never grants on its own. | P0 |
| AP-3a | Routines triggered by untrusted content (e.g. a school email) may act without asking only by filling validated slots (date, time, short title) into a fixed template to fixed recipients; any free text, link or new recipient asks. | P0 |
| AP-4 | Report "sent" only after delivery evidence (story 05). | P0 |
| AP-6 | Each automation has a mode — Do it, Draft for me, Just tell me — shown on its card and changeable in chat or portal. | P0 |
| AP-7 | Other people and their agents get access by tier (household adult, family, helper, friend, contact, unknown) per [permissions.md](permissions.md) Table 6; over-tier requests are declined politely and the user is told. | P0 (tiers for groups and people who message Rift) |
| AP-8 | "OK for the rest of this chat" permission for repeated actions in one conversation. | P0 |
| AP-5 | Portal permissions page: every grant with scope, expiry, uses; revoke in one tap; weekly brief lists grants used. | P1 |

### 6.8 Portal

Dashboard screens exist only with a written job (DEC-3).

| # | Requirement | Pri |
|---|---|---|
| PT-1 | Sign in via a magic link sent in the user's existing WhatsApp chat with Rift, or Google sign-in (RIFT-25). | P0 |
| PT-2 | Connections: every account with status, last sync, reconnect, remove (story 12, RIFT-43). | P0 |
| PT-3 | Web chat with Rift (same agent and memory). **Not in v1** (Adarsh, 2026-10-11); revisit after a ban or before ~100 users (ADR-0002 §5). | Later |
| PT-4 | Routines (RT-2) and approvals history. (Memory review is in chat only, MM-2.) | P1 |
| PT-4a | "What Rift is told" (the prompt layers and where each comes from) and "what did you do today" (actions, tools, approvals) views; also answerable in chat. | P1 |
| PT-5 | Usage shown only where measurable (DEC-20). Billing when decided. | P2 |
| PT-6 | Data controls: export my data; delete my account and data. | P1 |

### 6.9 Inputs

| # | Requirement | Pri |
|---|---|---|
| IN-1 | Text, voice notes (transcribed via a legitimate STT API — no spoofed client headers, RIFT-4), images, PDFs. | P0 |
| IN-2 | Rapid consecutive messages are batched into one turn; a new user message interrupts lower-priority background work. | P0 |
| IN-3 | Voice replies out. | P2 |
| IN-4 | Live calls. | Out of scope (idea to validate) |

### 6.10 Vault (brief: "Vault: logins and cards that Rift can use but cannot read", Oct 2026)

Rule: **Rift can use a secret; Rift cannot read a secret.** Secrets never go in the chat or to the AI model (the user's own Claude/ChatGPT plan included). Design: [ADR-0017](../adr/0017-vault.md), browser: [ADR-0018](../adr/0018-agent-browser.md). v1 scope chosen 2026-10-11.

| # | Requirement | Pri |
|---|---|---|
| VT-1 | Rift refuses a secret offered in chat and sends one secure-form link (single use, 10 min, bound to the user's number); the form shows what is saved, what can read it and how to remove it. | P0 |
| VT-2 | If a user pastes a secret, the gateway hides it before storage, memory or any model; Rift asks the user to delete the message and sends the link. | P0 |
| VT-3 | Save website logins bound to one exact site (Rift prefills the site); Rift signs in once and reports whether it works. | P0 |
| VT-4 | Save personal details (e.g. ID numbers, address) and fill them into forms on approved sites. | P0 |
| VT-5 | Ask before the first use on each site (per-item option: before each use); the YES is checked by code. OTP/phone prompts stop and ask the user. | P0 |
| VT-6 | Portal Vault page: items, each use (time, site, reason), replace or remove (no viewing saved passwords), pause the vault. Chat: list, remove, pause; adding always opens the form. | P0 |
| VT-7 | Payments: no stored cards; Rift sends the merchant's payment link and the user pays. | P0 |
| VT-7a | Import logins from a password-manager export **in the portal** (optional onboarding step "Bring your logins", and the Vault page; the agent never touches the file; in chat Rift sends the portal link, and a file sent in WhatsApp is also accepted — routed by the gateway straight to the vault, reviewed and confirmed the same way, with a nudge to delete it and use the portal next time): parsed and encrypted in the browser, nothing selected by default, sensitive account types excluded, saved only after a WhatsApp YES; Rift reminds the user to delete the file. | P1 |
| VT-8 | Cards via a wallet partner (one-time cards, YES per payment); authenticator codes; 1Password. | Next |

## 7. Out of scope for v0

Dedicated per-user numbers or SIM/eSIM (deferred, DEC-16); bring-your-own WhatsApp number as the agent's number; stored cards and agent-made payments (Rift sends payment links instead); travel bookings (DEC-13; restaurant, appointment and class bookings with no payment are in scope since 2026-10-31 through the browser, ADR-0033, to be logged against DEC-13); password-manager integrations (1Password is Next), org admin, DOCX export (RIFT-4); connectors beyond Google in v0 (other apps arrive through Composio, ADR-0019, as P1); full desktop computer use (the agent browser for vault tasks is in scope, ADR-0018); public sign-up; native mobile apps; wearables; live calls.

## 8. Success metrics

Measured from the first beta user. Targets are hypotheses to validate, not commitments.

| Metric | Definition | Beta target |
|---|---|---|
| Time to first useful result | First message → first confirmed reminder/event/log | Median < 5 min |
| Activation | Users with ≥1 confirmed routine within 24 h | ≥ 70% |
| Weekly active | Users who send ≥3 messages or act on ≥1 proactive message per week | ≥ 60% of onboarded at week 4 |
| Proactive usefulness | Share of proactive messages acted on or positively acknowledged | ≥ 40% |
| Approval load | Approval cards per active user per week after week 2 | < 3 |
| Proactive noise | Proactive messages muted, complained about, or "stop" replies | < 5% |
| Reminder reliability | Reminders delivered within 60 s of schedule | ≥ 99% |
| Approval safety | Outward actions sent outside a matching approval or standing grant | 0 |
| Memory correctness | Share of surfaced facts the user corrects | Track; investigate if > 10% |
| Reply latency | User message → first reply (text, no tools) | p50 < 4 s, p95 < 10 s |
| Cost per active user | Model + channel + infra, per weekly active user per month | Track from day 1; input to pricing (DEC-5/20) |
| Retention / willingness to pay | Pilots who keep using at week 8; pilots who agree to pay | Validate (DEC-19) |

## 9. Constraints that shape the release

These come from verified research (2026-10-11) and change earlier assumptions. Details: [platform-constraints.md](../research/platform-constraints.md).

1. **WhatsApp policy.** Meta bars general-purpose AI assistants from the official WhatsApp Business Platform for Singapore and India users. Unofficial linked-device libraries (Baileys) breach WhatsApp's consumer terms. The tech lead chose a Rift-owned number on Baileys, WhatsApp-only, for the closed beta (ADR-0002, accepted technically by Adarsh 2026-10-11); **the founders' sign-off on the ToS risk is pending** ([Q6](../open-questions.md)). Consequences: ban risk to the shared number; strict ban hygiene; required Google sign-in (ON-8a) so users can be emailed and sign in to the portal; a ban is an accepted outage in v1 until a new number is warmed.
2. **Bringing your own Claude/ChatGPT plan (DEC-2) is only possible through narrow, provider-sanctioned routes.**
   - **Claude:** Anthropic does not let products route requests through users' Free/Pro/Max credentials, offer Claude.ai login in their own app, or collect/store/intermediate those tokens; products and Agent SDK apps must use API keys. The one exception: a platform may host the **unmodified Claude Code binary** and let each user sign in to it with their own subscription through Anthropic's own flow, under Anthropic's Commercial Terms. Whether Rift's agent driving that hosted Claude Code counts as permitted is unclear; Anthropic's page says to contact sales for such cases.
   - **ChatGPT/Codex:** OpenAI's "Sign in with ChatGPT" lets users spend their plan in partner apps, but paid or hosted apps must join a waitlist and be approved.
   - **Direction (Adarsh, 2026-10-11):** the backend generates the Claude Code / Codex login link, the user connects their account, and Rift runs their agent on it; Rift keys only for onboarding and internal tasks. This sits partly outside the published Claude terms (see above), so founders' sign-off is pending. See ADR-0005 and [Q1](../open-questions.md).
3. **Gmail access needs Google verification.** `gmail.readonly` and `gmail.modify` are restricted scopes: OAuth verification plus an annual CASA security assessment. Until verified, a project is capped at **100 users for its lifetime** (counted as Google accounts that grant access, not Rift users), and "Testing" status expires tokens after 7 days. Calendar scopes are not restricted. **Plan:** ship calendar-based features first; start verification and CASA immediately; separate GCP projects for dev and prod (ADR-0009).
4. **Privacy law.** 18+ only; itemised consent per data source; breach runbooks for PDPA (assess ≤30 days, notify ≤3 days after) and DPDP (Board report ≤72 h). Children's data inside parents' school mail needs a counsel review under DPDP s.9 (open question).

## 10. Release plan

```mermaid
flowchart LR
    M0["M0 · Foundations<br/>repo, infra, CI, data model,<br/>box runtime spike (Boat),<br/>Google verification started"] --> M1["M1 · Talk to Rift<br/>WhatsApp, onboarding,<br/>connect Claude/Codex, box fleet,<br/>memory, reminders, lists, notes"]
    M1 --> M2["M2 · Connected<br/>Google Calendar (multi-account),<br/>first run (calendar), morning brief,<br/>household, approvals"]
    M2 --> M2V["M2b · Vault + agent browser<br/>secure form, logins, personal details,<br/>browser VMs, redaction"]
    M2V --> G1{{"Gate: UAT on rift-prod,<br/>no P0 open, vault pen test"}}
    G1 --> M3["M3 · Closed beta wave 1<br/>founders' week → 25–30 F&F,<br/>Rift in family groups (mention-only)"]
    M3 --> M4["M4 · Mail-aware<br/>Gmail after CASA: first run (mail),<br/>school mail, pre-meeting briefs, drafts"]
    M4 --> M5["M5 · Own WhatsApp<br/>linked-device: user's chats and groups,<br/>replies from own number"]
```

Dates are set on the Notion Build Board, not here. M4 is gated by Google's verification timeline.

## 11. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Rift number banned by WhatsApp | Medium | High (all users offline) | Ban hygiene (reply-first, no presence spam, rate limits); number warming; one number in v1 with an accepted outage until a new one is warmed; users emailed via Google; web chat or a standby number added after a first ban or before ~100 users (ADR-0002) |
| Meta enforces §4.7 against the unofficial route or changes the protocol | Medium | High | Channel adapter boundary; fallback channel; monitor 3P Agents beta |
| Google verification/CASA slower than planned | Medium | High for mail features | Calendar-first scope; start now; dev/prod GCP split |
| Model cost exceeds willingness to pay | Medium | High | Measure cost per user from day 1; prompt caching; model routing; budgets |
| Proactivity feels spammy | Medium | Medium | Notification gate, budgets, feedback loop, evals |
| Wrong fact or missed event damages trust | Medium | High | Sources on every fact; confirmation before adding events; reliability SLOs; evals from every bug |
| Vault breach or secret leak to a model | Low | Very high | Separate vault service and KMS key, browser VM separate from the model, redaction with canary tests, pen test before wave 1 (ADR-0017/0018) |
| Prompt injection via email/forwarded content triggers an action | Medium | High | Untrusted-content isolation, approval for every outward action, auto-review (ADR-0010) |
| Data breach of tokens or chats | Low | Very high | KMS envelope encryption, RLS, least privilege, audit log, breach runbook ([threat model](../security/threat-model.md)) |

## 12. Open decisions

Tracked in [open-questions.md](../open-questions.md). The ones that block build: DEC-2/DEC-5 re-decision (who pays for models, pricing); confirming v0 scope with Shaurya; DEC-6 hosting account; voice transcription vendor.

## Sources

From the Rift Notion workspace (read 2026-10-11): Rift home; Product direction (4 Oct 2026); Onboarding flow; Review the screens (12 stories); Screen Reviews database; Decisions Log (DEC-1 to DEC-22); Build Board (RIFT-1 to RIFT-48); Rift — Sprints 1–3 (6 Oct 2026); Memory migration research; SOP; Agent Flow Maps. Research: [competitors](../research/competitors.md), [platform constraints](../research/platform-constraints.md), [OSS landscape](../research/oss-landscape.md).
