> Status: Research · 2026-10-12

# Chat before a plan is connected, non-users in groups, and background work, on ~zero Rift tokens

This page answers four questions from the tech lead. In each case Rift spends (close to) none of its own model tokens, because users must connect their own Claude Code or Codex plan (ADR-0005 item 0).

1. What does Rift do when someone messages it on WhatsApp before they have finished setup?
2. What happens when a group member who is not a Rift user @mentions Rift?
3. How should onboarding guidance work without a model?
4. Where should background work run (memory extraction, nightly consolidation, first read, morning brief)?

It builds on [byo-plan-onboarding.md](byo-plan-onboarding.md) ("BYO") and [chat-first-onboarding.md](chat-first-onboarding.md) ("CF"), and does not repeat their sources.

**This page recommends; it does not decide.** Several Accepted ADRs currently say the opposite, and Accepted ADRs win until they are amended (AGENTS.md):
- ADR-0005 item 0 and §2 give Rift-keyed models the `onboarding` and `fast` roles, plus fallbacks.
- ADR-0004's status line keeps a harness for exactly those roles.
- ADR-0008 runs memory extraction and nightly consolidation on `fast` in the control plane.
- ADR-0016 §3 has pre-connect users "chat on the onboarding model".
- ADR-0016 §4.7 and ADR-0002 §7 answer group non-users "on the Rift-keyed model".

§6 lists the amendments this page proposes.

**Source tags.** [P] = primary page, opened 2026-10-12. [S] = secondary or search summary. [U] = not documented. [R] = this repository.

---

## 0. Summary

1. **Before setup, Rift is a deterministic state machine, not a model.** It uses canned, warm copy; at most 3 numbered options that also accept free text; and one resume link: account-specific only if the number is already bound to the account, otherwise a generic link via Google sign-in (§3). Anything off-script gets one fixed reply that points back to setup. Rift spends 0 tokens.
2. **Group mentions run on the mentioning member's own plan,** or on their household's shared plan. If the member has no plan, Rift posts one polite canned line, at most once per person per group every 30 days, and otherwise stays silent. This replaces ADR-0016 §4.7's Rift-keyed answer.
3. **Background work runs on the user's plan in their box, or as plain code.**
   - Memory is written during the turn by the agent itself.
   - v1 nightly consolidation is already code-only.
   - The first read and the morning brief run in the box.
   - The notification gate, routing, redaction and acknowledgements are code.
4. **No Rift-keyed model in v1.** A tiny classifier is the only use worth keeping as an option. It stays off by default, under a global monthly hard cap with a kill switch, and is turned on only if logs of unmatched messages show that keywords fail.
5. **"~Zero tokens" is not "~zero cost".** Rift still pays for speech-to-text (ADR-0014), embeddings (ADR-0008) and box compute. These need their own decision (§7).
6. **This is stricter than the market.** Every BYOK product we checked keeps a small vendor-paid slice (§1). Rift can afford not to, because nothing it must do before setup needs language understanding.

---

## 1. What comparable products do

| Product | Before the user's model is connected | When the user's plan is out or at its limit | Vendor-paid slice kept | Source |
|---|---|---|---|---|
| **Cantelop** (hosted Claude Code per user) | "A Session can be created before the user signs in, but each turn fails without calling a model until they do." What the user sees is not documented | `auth.required` event when Claude reports the user signed out | None stated | [P](https://cantelop.com/guides/claude-code) |
| **Raycast** (local BYO Claude or ChatGPT plan) | Subscription models are greyed out, with a "Check Connection" notice | "the chat pauses until then"; "Raycast doesn't switch you to Raycast AI credits automatically" | Some server-side tools "still use a Raycast AI model for that step and count against your AI credits" (for example, image generation) | [P](https://manual.raycast.com/ai/bring-your-own-subscription) |
| **Cursor** (custom API keys) | Cursor's own models | Not applicable | "Custom API keys only work with chat models"; "Tab completion continues using Cursor's built-in models" | [P](https://cursor.com/docs/settings/api-keys) |
| **Hostinger Managed OpenClaw** | Plan connection requires an active service; the app uses "either a ChatGPT subscription or an OpenAI API key—never both" | Not documented [U] | Bundled credits are the default (BYO §1.1); not stated on this page | [P](https://www.hostinger.com/support/?p=13898) |
| **Maritime, KiloClaw** | Fall back to the vendor's metered credits | Credits | Credits | BYO §1.1 [P] |
| **Poke** (own models; included as the "never go dark" pattern) | Not applicable | "Poke never stops responding", "lighter mode… stays quick for everyday requests", heavy work deferred to the reset | All of it | [P](https://poke.com/docs/usage-and-resets) |
| **ChatGPT on WhatsApp (1-800-ChatGPT)** | Answered without an account, on unpublished daily limits; linking an account raised them (CF §1.1) | Warning near the limit | All of it | CF §1.1 [S] |
| **T3 Chat** (BYOK) | Which features use the user's key: not documented [U] | [U] | [U] | [S](https://www.g2.com/products/t3-chat/discuss) |
| **Meta AI in WhatsApp groups** | Not applicable | Not applicable | Not applicable. Meta AI sees only messages that @mention it or are forwarded to it | [S fact-check citing WhatsApp Help Center](https://factly.in/meta-ai-cannot-access-whatsapp-groups-individual-chats-or-contact-details-the-viral-claim-is-fake) |

**What this shows**

- **Running zero model calls before connection has a shipped precedent** (Cantelop). So does pausing at the limit with no paid fallback (Raycast). Both are the patterns Rift needs.
- **Every BYOK product still keeps a small slice that the vendor pays for:**
  - Cursor: Tab completion.
  - Raycast: server-side tools.
  - Hostinger, Maritime and Kilo: credits.
  
  Nobody we found runs at a true zero. Rift can, because it needs no language understanding before setup, and code covers its plumbing (routing, gating, redaction).
- **No product documents the pre-connect *chat* experience** [U]. The CF §1 table shows the same gap for unknown senders, so the copy in §4 is designed from first principles.

**Deterministic bots vs LLM bots: design evidence**

- The main failure of rule-based WhatsApp bots is the dead end: the user types something the menu does not list and the flow stops (search summary of [S](https://wordpress-1rwf.onrender.com/?p=665) and [S](https://codewords.ai/blog/how-to-design-whatsapp-bot-conversations); page not opened).
- Fix it with an honest fallback that "says plainly that it cannot help with this", states what happens next, and offers a person. Escalate "after one unsuccessful attempt at clarification rather than three". Log every failure as input for improving the flow [S CodeWords](https://codewords.ai/blog/how-to-handle-edge-cases-in-whatsapp-chatbot-flows).
- Hybrid designs pair a menu for common intents with a free-text node [S Chakra](https://chakrahq.com/article/whatsapp-chatbot-flow-design-templates-examples/). Rift's free-text node is "finish setup and your own plan will answer".

**Cheap routing without generation**

- **Keyword and regex routing** costs nothing and is fully predictable. The gateway already does this [R]:
  - `apps/gateway/src/gateway.ts:212` accepts `1 / yes / yes, stay / stay` for the group confirmation;
  - the waitlist reply (`:237–247`) and the welcome (`:86`) are fixed strings.
- **Embedding routers** (aurelio-labs `semantic-router`, MIT) route by similarity to example phrases, with no generation. They can run fully locally, but they still need an embedding model, and their accuracy depends on the examples and thresholds [S](https://docs.aurelio.ai/).
- **Model routers** (RouteLLM) cut cost by sending easy queries to a weak model: over 2x savings on MMLU and MT Bench, per summaries of the paper [S](https://arxiv.org/pdf/2406.18665v2) (not opened). This helps once a model is already answering. It does not help Rift before setup, where the right number of model calls is zero.

---

## 2. Policy table

"Tokens" means who pays for LLM tokens:
- **none:** no model call;
- **Rift tiny:** the optional classifier in §5, off by default;
- **user plan:** the user's own Claude Code or Codex session, in their box.

| # | Situation | What Rift does | Tokens |
|---|---|---|---|
| 1 | **Non-invited sender, 1:1** | One fixed waitlist reply, then silence for 12 months (CF §3; already built [R]). Rift discards the message body, downloads no media and calls no model | none |
| 2 | **Invited number or valid code, no account yet** | State machine (§3): a welcome with a privacy line, the setup link and 3 numbered help options. Direct messages without a website code first get the notice and "Reply OK to start" (CF §5 item 6). The link is generic, not account-specific (see §3 binding rule) | none (Rift tiny only if §5 is enabled) |
| 3 | **Account exists, setup incomplete** (no plan connected; Google data not granted) | **If the number is bound to the account** (WhatsApp-first entry, or the WhatsApp code already sent): resume message naming the exact step, with a fresh signed link (ADR-0015 §4) and the same help options. **If not bound** (web-first user stuck before step 4 who texts without a code): treated as row 2, generic link only | none (Rift tiny only if §5 is enabled) |
| 4 | **Off-script message before setup** (a task, a question, chit-chat, any language) | One canned reply: "I can help once setup is done", plus the link. A second unmatched message within 24 h gets a shorter line pointing to a person. Every unmatched input is counted for review (§5) | none (Rift tiny only if §5 is enabled) |
| 5 | **Voice note, photo or document before setup** | Canned reply. No download, no transcription (speech-to-text is a Rift cost, ADR-0014) | none |
| 6 | **STOP / START / "delete my data" / DELETE** (any state) | Gateway keywords, confirmation step, fixed copy (CF §5 items 11–12) | none |
| 7 | **Pre-setup reply budget used up** (20 replies a day per number) | One line ("let's continue tomorrow"), then silence until local midnight | none |
| 8 | **Plan connected, 1:1 chat** | The user's agent in their box (ADR-0016) | user plan |
| 9 | **Household member with no plan of their own; the owner shares a household plan** (ADR-0005 item 0) | Runs on the household plan; the owner's messages queue first | user plan (the owner's) |
| 10 | **Plan at its limit** | Canned notice with the reset time if the CLI reports one (never invented, DEC-20). The message is saved and answered automatically after the reset. Reminders still fire (delivery is plain code). **No Rift fallback.** This answers Q16 with Raycast's pattern | none, then user plan |
| 11 | **Plan signed out, cancelled or downgraded** | One reconnect link (deterministic). Messages queue for up to 24 h; after that the user gets a "send it again once you've reconnected" line. Reminders keep firing (BYO §2.2 item 6) | none |
| 12 | **Box busy or at its start limit** (ADR-0016: 12 a minute, 60 an hour, 200 a day) | Canned "Got it, give me a moment", then queue. This replaces ADR-0016's "short fast-model reply" | none |
| 13 | **Pure acknowledgement** ("ok", "thanks", a thumbs-up) with no open question from Rift | Recorded, no reply, no box wake. If Rift asked something (approval, a slot question), the gateway's approval handler or the box takes it | none |
| 14 | **Group @mention by a connected Rift user** | Their box, with group-only context, in the group folder (ADR-0016 §4.7). Posting stays approval-gated under ADR-0010 | user plan |
| 15 | **Group @mention by a household member on a shared plan** | As in row 9, with group-only context | user plan (the owner's) |
| 16 | **Group @mention by a non-user, or by a user with no connected plan** | One canned line as a quoted reply, at most once per sender per group per 30 days; silence otherwise. No waitlist link in groups (CF §3 item 5). No private message to them: they have not messaged Rift 1:1, so reply-first forbids it | none |
| 17 | **Group message that does not mention Rift** | Stored as group context only (ADR-0002 §7); no reply | none |
| 18 | **Memory extraction** | The agent writes facts **during the turn** with `memory_write` (ADR-0008 already skips facts written in the turn). If evals show recall is too low, add one batched post-turn pass while the box is still warm (the 10-minute idle window), never a separate wake | user plan |
| 19 | **Nightly consolidation** | v1 runs only the code steps, as ADR-0008 already specifies: zero tokens today. Later LLM merging and summaries run in the box, piggybacked on the morning-brief pre-wake, skipped if the plan is at its limit or near it | none (v1); user plan (later) |
| 20 | **First-run read of Google** | In the box, on the user's plan, with a budget cap (BYO §4.1 step 5) | user plan |
| 21 | **Morning brief and routines** | In the box, on the user's plan. **If the plan is out:** a code-rendered calendar-only brief ("Today: 8:00 school run, …") with a one-line note, instead of a Rift-keyed model | user plan; none when the plan is out |
| 22 | **Reminders firing** | Scheduled sends; no model | none |
| 23 | **Notification gate** (quiet hours, daily caps, dedupe) | Rules in code. Any "is this worth sending?" judgement happens inside the routine's own box run | none / user plan |
| 24 | **Auto-review of outward actions** (ADR-0010) | Deterministic policy checks first. The model review runs as a **separate, tool-less CLI call with fresh context** in the user's box, so it stays independent of the session that proposed the action | user plan |
| 25 | **Routing, redaction, untrusted-content fencing** | Code (model choice is configuration, e.g. `WORKER_CLAUDE_MODEL`; redaction is pattern-based, ADR-0015 §7) | none |
| 26 | **Not LLM tokens, but still Rift cost** | Speech-to-text after setup (capped at 20 minutes a day, ADR-0014 §4a). Embeddings for memory search. Box compute | Rift pays (non-token) |

**Box start budget.** Rows 18–21 must not add wakes of their own. The plan:
- extraction happens inside the turn;
- consolidation and the brief share one pre-wake;
- the first read runs while the box is up from the plan connection.

Without this, a few dozen users would use up the 200-starts-a-day budget.

**The user's 5-hour window.** Background work on the user's plan uses up their own limit. Keep each job capped. Run nightly work at about 03:00 local. Skip it when the CLI last reported the plan at or near its limit.

---

## 3. The pre-setup state machine

It lives in the gateway (or a small `onboarding` module the gateway calls), next to the existing waitlist and group-confirmation handlers. `apps/worker/src/turn.ts:99` already returns `null` when there is no plan ("onboarding model path… not in this build yet") [R]. **No LLM onboarding path exists today, so none needs to be removed. It only needs to stay unbuilt.**

**States** (derived from the account record; nothing new is stored beyond counters):

| State | Entered when | Reply on any message |
|---|---|---|
| `stranger` | Not allowlisted, no valid code | Waitlist reply once (row 1) |
| `invited_unconfirmed` | Allowlisted number messaged directly, without a website code (no notice seen yet) | Notice N ("Reply OK to start"). Nothing beyond the number's keyed hash is stored until OK; deleted after 7 days without OK (CF §4.2) |
| `invited` | Allowlisted number after OK, or arrived with a valid website code; **number not bound to any account** | Welcome A (generic link) |
| `needs_plan` | Account exists, plan not connected | Resume B (step "Connect your plan") |
| `needs_google_data` | Plan connected, Calendar and Gmail not yet decided | Resume B (step "Calendar and email") |
| `plan_paused` | Plan at its limit or signed out | Row 10 or 11 copy |
| `active` | Plan connected and setup complete | Box turn |

**Keywords** (matched after lowercasing, trimming and stripping punctuation; numbers also match):

| Input | Action |
|---|---|
| `1`, "plans", "which plan", "what plan", "price", "cost" | Plans answer (C1) |
| `2`, "what is rift", "what can you do", "help" | What Rift does (C2) |
| `3`, "human", "person", "support", "contact" | Support contact (C3) |
| "link", "new link", "setup", "set up", "continue", "start" | Fresh signed resume link |
| "code", "paste", "not working", "expired", "device code" | Code-step help (C4) |
| "email me", "computer", "laptop" | Sends the resume link to the Google email if the account has one (BYO §3.5); otherwise C3 |
| STOP / START / "delete my data" / DELETE | CF §5 handlers |
| Anything else, media included | Off-script reply D (first time in 24 h), then E |

**Binding rule (security).** Under order D the number is bound to an account only at the final WhatsApp-code step (ADR-0015 §2a). Before that, Rift knows the number but not whose account it belongs to.
- **Bound number** (WhatsApp-first entry, or the code already sent): the account-specific resume link (copy B). This link is user-bound and single-use (ADR-0015 §4).
- **Unbound but allowlisted number, or valid invite code:** only a **generic** "continue setup" link. It lands on Google sign-in and then resumes the signed-in account at its own step (copy A).
- **Never** issue a signed link for an account that the sender's number is not bound to. Never say "you stopped at X" to an unbound number.

**Email-invited, number not on the allowlist.** Such a person gets the waitlist reply, which is a trap if they have already started on the web. Add one neutral line to the fixed reply for everyone: "Already started on the website? Continue at {site}." It reveals nothing about anyone, so the reply stays byte-identical for every reason (CF §3 item 2).

**Rules**
- At most 3 numbered options, always accepting free text (ADR-0002 §6).
- One ask per message.
- Each message is under about 60 words, with no emojis (CF §5).
- The link is mentioned unprompted at most once per conversation and is otherwise sent only on request (CF §2.3).
- No standalone nudges.
- Store a counter of unmatched inputs per day, and the unmatched text only inside the account's existing retention schedule (CF §4.2), redacted. Its only purpose is to tune keywords and copy.

**Language.** v1 ships English copy only. If the message is clearly in another script, a fixed line says setup help is in English for now, and the setup pages carry the same steps. Add Hindi and Tamil translations (pre-written, not generated; CF §5 item 10) before the beta widens beyond wave 1.

---

## 4. Copy

Placeholders are in braces. Final wording goes through product review. Plan names follow BYO §4.4 (the ChatGPT Go eligibility conflict in BYO §5 item 8 must be settled first).

**N. Notice first (direct message without a website code)** (CF §7)
> Hi, I'm Rift. Before we start: I keep what you send me so I can help, and you can delete it any time. Rift is for adults 18+. Terms and privacy: {notice_link}
> Reply OK to start.

**A. Welcome (invited, number not yet bound; generic link)**
> Hi, I'm Rift. You're on the invite list. Privacy: {notice_link}
> I run on your own Claude or ChatGPT plan, so setup takes about 3 minutes in your browser: {setup_link}
> Reply 1 for which plans work, 2 for what I do, 3 to reach a person. Say "delete my data" any time.

**B. Resume (number bound to an account, setup incomplete)**
> Welcome back. You stopped at "{step_name}". It takes about a minute: {resume_link}
> Reply 1 for which plans work, 2 if the code step is stuck, 3 to reach a person.

*(In B, option 2 maps to C4.)*

**C1. Plans**
> I work with Claude Pro or Max, or ChatGPT Plus or Pro. Free plans and ChatGPT Go don't include what I need. You buy the plan from Claude or ChatGPT directly, and I share its limits with your own use.

**C2. What Rift does**
> I help run family life from WhatsApp: reminders, lists, your calendar and school emails, and a short morning brief. It all starts once setup is done.

**C3. A person**
> You can reach the Rift team at {support_email}. We usually reply within a day.

**C4. Code step help**
> After you sign in on Claude's or ChatGPT's page, it shows a code. Copy it, go back to the setup page and paste it. Codes last 10 minutes; if yours expired, tap "Start again". Say "email me" to finish on a computer.

**D. Off-script (first time in 24 h)**
> I can help with that once setup is done. I work on your own AI plan, and it isn't connected yet. Pick up where you left off: {resume_link}

**E. Off-script (again)**
> Until setup is done I can only help with getting set up. Say "new link" for a fresh link, or 3 to reach a person.

**F. Voice note or photo before setup**
> I can't open voice notes or photos until setup is done. Say "new link" and I'll send you back to where you stopped.

**G. Daily budget reached**
> Let's pick this up tomorrow. Say "new link" any time you're ready.

**H. Plan at its limit**
> Your {provider} plan has hit its limit until {reset_time}. I've saved your message and will reply then. Reminders still go out as planned.

*(If the CLI reports no reset time, use "I'll reply as soon as it's available again".)*

**I. Plan signed out**
> Your {provider} plan got disconnected, so I've paused. Reconnect here, it takes about a minute: {reconnect_link}. Your reminders still go out.

**J. Busy**
> Got it. Give me a moment.

**K. Group, non-user mention** (quoted reply; at most once per sender per group per 30 days)
> I can only help people who have set up Rift. Someone here who uses Rift can ask me for you.

*(It names no one and gives no link, so it reveals nobody's account status beyond what the group already sees.)*

**L. Morning brief while the plan is out**
> Good morning. Today: {calendar_lines}. Your {provider} plan is at its limit, so this is the short version.

---

## 5. Is a tiny Rift-keyed model justified?

**Not in v1.** Nothing in §3 needs language understanding:
- the job of every pre-setup message is "go finish setup";
- a wrong guess costs one extra line;
- reply D already handles everything the keywords miss.

**When to reconsider:** if the unmatched-input logs show that a meaningful share of messages are setup questions the keywords miss (for example, more than 20% of unmatched inputs over two weeks, by manual review). The candidates, in order:

1. **More keywords and aliases.** Free; this is the first fix.
2. **A local embedding router** (`semantic-router`, MIT, with a small local encoder). No per-token cost, but it adds a model artefact to the gateway.
3. **A hosted classifier on Haiku 5.5**, with one-word output from a fixed list (`plans`, `what_is_rift`, `code_help`, `link`, `person`, `other`) that maps to canned copy. It must never generate replies.

**Cost of option 3 at ADR-0005 prices** ($0.10 input / $0.50 output per million tokens):

| Item | Value |
|---|---|
| One classification (about 350 input tokens, below the 512-token caching minimum, plus about 3 output tokens) | about $0.00004 |
| 10,000 classifications | about $0.40 |

**Guards if it is ever turned on:**
- off by default behind a flag;
- runs only for invited or account states, never for strangers or groups;
- the input is fenced as untrusted;
- at most 10 classifications per number per day;
- a **global hard cap of $5 a month**, enforced as a counter in Postgres; at the cap the flag flips off and the team is alerted;
- every call writes a `usage_event`.

At that cap the money is trivial. The real costs are a second vendor key and a prompt-injection surface, which is why the answer for v1 is still no.

**Group extension (not v1):** a group's adder could opt in to "let members use my plan for @Rift questions in this group". That would spend a plan owner's limits on people outside their household, and provider consumer terms are per individual (ADR-0005 item 0 note). Leave it for the Q1 compliance revisit.

---

## 6. Proposed ADR changes (not edited here)

| ADR | Today | Proposed |
|---|---|---|
| **0005** item 0 | Rift keys "guide onboarding, run background roles (`fast`) and cover a capped fallback" | "Rift spends no model tokens on users in v1. Onboarding is deterministic; background work runs on the user's plan or as code; there is no fallback. One optional classifier, off by default, under a global hard cap (§5)" |
| **0005** §2 `onboarding` row | Cheap model via OpenRouter, Rift key | **Not a model role.** A deterministic flow in the gateway (§3). RIFT-22 (OpenRouter onboarding model) is closed or repurposed. DEC-12's "cheap OpenRouter model before a user is activated" needs a new Notion decision (founders) |
| **0005** §2 `fast` row | Routing, notification gate, memory extraction, auto-review on a Rift key | **Split three ways:** code (routing, notification gate, redaction, acknowledgements, busy replies); user's box (memory extraction in the turn, auto-review as a separate tool-less call, later consolidation steps); optional `classify` role (§5, off) |
| **0005** §2 `automation` row | User plan, with a Rift-keyed fallback | User plan only. When the plan is out: a code-rendered short brief; routines are queued, not run |
| **0005** §2 `conversation` fallback and §3a | Fallback TBD; $1 per user per month cap | Fallback off; §3a's per-user cap set to $0 and the global cap kept as the switch for the optional classifier. This resolves Q16 (pause, no fallback) and narrows Q2 |
| **0004** status | Harness for onboarding, `fast`, fallback, group non-users | Nothing left to run in v1 except the optional classifier. **Question for deciders:** keep the harness dormant behind the model router interface, or retire the ADR to "Superseded by 0016" |
| **0008** | Extraction and nightly consolidation on `fast` in the control plane; cost about $0.24 per user per month | Extraction in the turn, plus an optional warm post-turn pass in the box. Consolidation stays code-only in v1; later LLM steps run in the box on the shared brief pre-wake. Rift's token cost becomes ~$0, and embeddings are costed separately |
| **0016** §3, last paragraph | "Before connecting, the user chats on the onboarding model"; on sign-out "answers on the onboarding model" | Deterministic flow (§3); on sign-out, copy I plus queueing (row 11) |
| **0016** §4.7 and **0002** §7 "Who answers" | Non-user or no plan → Rift-keyed model with group-only context | Non-user or no plan → canned line K, rate-limited, otherwise silent. Also state that fixed system notices (group confirmation, line K) are exempt from the ADR-0010 private approval step, since they are not agent output |
| **0016** start limits | "a short fast-model reply" | Canned busy line J |
| **0010** auto-review | Runs on `fast` | Deterministic policy first, then a tool-less fresh-context call on the user's plan |

---

## 7. Open points

1. **Speech-to-text after setup is the largest remaining Rift cost.** Options: a capped paid STT API (the current ADR-0014 position); local Whisper (MIT) in the box or the control plane, which costs CPU and memory, not tokens; or asking users to type when over the cap. Needs a cost check against Maritime box sizes.
2. **Embeddings for memory search.** Choose between a hosted API and a local open model (licence check per AGENTS.md). This is not covered by "~zero tokens".
3. **Extraction quality on the in-turn route.** Run ADR-0008's extraction eval set comparing in-turn writes against a dedicated pass before M1 exit. The warm post-turn pass is the fallback if in-turn recall is low.
4. **Queued answers after a limit resets** (row 10) are sent without a new message from the user. Each one replies to a message the user sent, so reply-first holds, but each counts against the proactive cap. Confirm with the notification-gate owner.
5. **Group line K frequency** (once per sender per group per 30 days) is a guess. Watch for complaints that Rift "ignores grandma", and for spam signals.
6. **Unmatched-input text retention** (§3) must fit CF §4.2 and the DPDP notice. Counting alone may be enough if the text is felt to be too sensitive.
7. **Founders:** confirm that "~zero" means zero (no classifier, no fallback) for wave 1, and log it as a DEC that supersedes DEC-12's onboarding model.

## Sources

- [Cantelop, Claude Code guide](https://cantelop.com/guides/claude-code) [P]
- [Raycast, Bring your own subscription](https://manual.raycast.com/ai/bring-your-own-subscription) [P]
- [Cursor, API keys](https://cursor.com/docs/settings/api-keys) [P]
- [Hostinger, Use your ChatGPT subscription in Managed OpenClaw](https://www.hostinger.com/support/?p=13898) [P]
- [Poke, Usage and resets](https://poke.com/docs/usage-and-resets) [P]
- [RouteLLM paper (arXiv 2406.18665)](https://arxiv.org/pdf/2406.18665v2) [S, via search summary] · [LMSYS blog](https://lmsys.org/blog/2024-07-01-routellm/) [S]
- [Aurelio semantic-router docs](https://docs.aurelio.ai/) [S]; licence MIT per the GitHub API, checked 2026-10-12
- [Factly fact-check on Meta AI in WhatsApp groups](https://factly.in/meta-ai-cannot-access-whatsapp-groups-individual-chats-or-contact-details-the-viral-claim-is-fake) [S] · [Newschecker](https://www.newschecker.in/fact-check/meta-ai-accessing-personal-chats-on-whatsapp-heres-the-full-fact-behind-viral-message) [S]
- [CodeWords, Edge cases in WhatsApp chatbot flows](https://codewords.ai/blog/how-to-handle-edge-cases-in-whatsapp-chatbot-flows) [S] · [Chakra, flow templates](https://chakrahq.com/article/whatsapp-chatbot-flow-design-templates-examples/) [S] · [WhatsApp API chatbot: effective or not?](https://wordpress-1rwf.onrender.com/?p=665) [S]
- [T3 Chat on G2](https://www.g2.com/products/t3-chat/discuss) [S] (BYOK scope not documented)
- Internal: [byo-plan-onboarding.md](byo-plan-onboarding.md), [chat-first-onboarding.md](chat-first-onboarding.md), ADR-0002, 0004, 0005, 0008, 0010, 0014, 0015, 0016; `apps/gateway/src/gateway.ts`, `apps/worker/src/turn.ts` [R]
