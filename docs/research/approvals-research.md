> Status: Research input · 2026-10-11 · ADRs decide.

# When personal AI agents ask vs act: approval models, and a proposed model for Rift

Research date: 2026-10-11. Sources are primary (vendor docs, help centres, terms, official blogs) unless tagged **[secondary]**. Every primary page cited was opened in full (Exa fetch or WebFetch), and the quotes were checked against the fetched text. Pages opened only for context are marked "snippet only" in the source table. Short quotes are verbatim. The source list is at the end.

Rift context (from repo docs): Rift sends WhatsApp messages **from Rift-owned numbers**, not from the user's own account (ADR-0002). Reply-first means Rift can never message a WhatsApp identity that has not messaged Rift first. "Sending as the user" in practice means Gmail and Calendar invites; v1 connectors are "Gmail and Google Calendar only" (ADR-0009). Today ADR-0010 makes every `outward` action need "auto-review **and** explicit user approval, every time", and §6 says "No standing 'always allow' for sending as the user in v1". PRD AP-3 has the same rule.

---

## 1. Findings by product

### 1.1 Meta Muse (Sentinel)

- **Architecture.** "Sentinel is the sole permission authority for connector actions and network egress… Muse proposes actions, but only Sentinel can grant permission." Sentinel "evaluates the connector policy, which has been set by the user, and decides whether the action should be allowed, denied, or to ask the user." (research.meta.ai)
- **Grant types (blog).** "Approvals… are strict capabilities, not conversational suggestions. They're bound to the particular connector/destination and use case. Muse has support for obtaining one-time, session-scoped, task-scoped, time-bounded, or perpetual permission. Sentinel decides which grant types to present." (research.meta.ai)
- **Grant types (help centre).** The help centre lists different options. Users see "Allow once", "Allow for this task", "Allow for this site" ("this type of action for this website in the future without asking again"), "Always allow" ("this type of action for this Connector in the future") and "Deny". **Gap:** the blog's session-scoped and time-bounded grants are not exposed in the help centre's list. (meta.com help)
- **Defaults.** For connectors the default is "Ask for some actions". Muse "will ask for permission before every write action and important read actions". The alternative is "Always ask", which asks "before any action". For the web, Muse asks "when your information may be shared or it visits a website that is unfamiliar". Users can manage grants per connector, per "scheduled task", and through an "Allowed websites" list with revoke. (meta.com help)
- **What is auto.** "Read-only, previously allowed, or demonstrably low-risk actions can proceed without interruption. The goal is to put friction where consent matters." (research.meta.ai)
- **Taint rule.** "Tainted egress": a process becomes tainted "if it reads user data… Tainted or unverifiable processes lose auto-allow and fall back to the normal approval flow." (research.meta.ai)
- **Approval channel.** The approval dialog appears "directly within the client UI — not via their conversation with Muse". (research.meta.ai)
- **Learning.** "Your Muse learns over time which decisions need your sign off." No mechanism is documented. (meta.com help)
- **Always gated.** Muse "checks with the person before sensitive actions like sending an email or making a purchase". (about.fb.com)
- **Cautionary case [secondary].** A YouTuber said Muse gave his address to a Marketplace buyer after he had ticked "Allow Always". (thenextweb, citing Business Insider)

### 1.2 Grok Bot (xAI)

- **Card options.** "Allow once lets the Bot continue with that action, Always allow can save a matching rule, and Deny blocks it."
- **Auto Review is a filter, not consent.** "Ask first rules always stop matching actions for you. Allow automatically rules let matching actions proceed only when the automated review does not identify another reason to stop… If both kinds of rule match, Ask first wins." Auto Review "should complement, not replace, least privilege and explicit approval boundaries."
- **Unattended expiry.** "An approval from work that started without you, such as a routine, a trigger, or a message from another Bot, expires after about 10 minutes… the action does not run." An expired card "may offer Always allow this in the future, which adds the proposed rule… without running the expired action." Approvals from a chat you are in wait for your answer.
- **Recommended rule shape.** Write "narrow rules around a known action and scope". Avoid broad rules like "allow everything in the browser". Keep "sending, publishing, purchasing, deletion, and production changes behind approval".
- **Human-only steps.** Passwords, 2FA, CAPTCHAs and "payment confirmations" are handed to the user via takeover.
- **Local computer.** Execution on the user's own computer defaults to "Ask every time". (all docs.x.ai)

### 1.3 OpenAI Dots

- **Four behaviours per rule.** Custom Rules offer "Take action without asking", "Take action if pre-approved" (learn.chatgpt.com calls it "Take action when you say so"), "Ask before taking action" and "Hand off to you". "'Pre-approved' means you explicitly requested the action in your prompt." (help.openai.com 20001530; learn.chatgpt.com)
- **Built-in tiers.**
  - Password changes and money transfers: "require you to take over".
  - Permanent deletes and software installs: "may require approval each time".
  - Recurring messages: "you can give your approval in advance instead of each time". (help.openai.com 20001529)
- **Scope of an advance approval.** "For a future message, include who it should go to, what it should say, and when or under what conditions… Approving one message does not give your dot ongoing permission to contact people on your behalf." Also: "Asking for a draft doesn't authorize sending it." (help.openai.com)
- **Auto-review.** Auto-review "checks certain planned actions against your instructions, Custom Rules, and safety requirements before they run". For example, before an email it "checks the recipient and message". Users cannot turn it off, and "Your approval cannot override core safety requirements". (help.openai.com)
- **Background work.** Proactive research "cannot directly send messages to other people, change content through plugins, or control a browser or computer". Any follow-up follows normal action rules. "Assigned recurring tasks can include actions you've authorized." (help.openai.com; learn.chatgpt.com tasks-and-memory)
- **Untrusted content.** Content the dot encounters "does not grant permission on its own". (help.openai.com)
- **Purchases.** Purchases with a card saved on a merchant site "require your approval, which may be given in advance when it specifically covers the purchase." Rules cannot remove "approval to use a saved login". (help.openai.com; learn.chatgpt.com)

### 1.4 ChatGPT agent / Operator

- **Status.** The help centre now says "ChatGPT agent is no longer available. Use ChatGPT Work…". It is included here as a historical baseline. (help.openai.com 11752874)
- **Confirmations.** The agent is "trained… to ask the user for confirmations before finalizing actions that affect the state of the world (e.g., before completing a purchase or sending an email)". (system card)
- **Watch mode.** In sensitive contexts, such as being logged into email or banking, "Watch Mode" pauses "when the user becomes inactive or navigates away". Logins use takeover. (system card; help.openai.com 11752874)
- **Desktop site tools.** These ask before "sharing personal information, making purchases, deleting data, changing account permissions, or sending messages… even if you previously approved the website or task." (help.openai.com 20001423)

### 1.5 Gemini Spark (Google)

- **Confirmation list.** Spark is "designed to ask for your review and confirmation before… Sending communications, modifying your data, making purchases, and submitting web forms". (support.google.com 17094507)
- **Browsing.** "The first time Gemini Spark needs to browse… Chrome will ask you for permission… After that, for every task that involves web browsing, Spark will ask for confirmation first." (support.google.com 16821166)
- **Takeover list.** Takeover applies to "Finalizing financial transactions", "Accepting terms of service" and "Creating an account". Confirmation also covers "Scheduling events" and "Accessing sites with highly sensitive financial or health data". (16821166)
- **Explicit exception.** "Gemini can perform bulk actions on private tasks in Google Tasks without your confirmation." (17094507)
- **Schedules.** "If a schedule runs when you are offline, you may not be able to stop Gemini from completing an unintended action. Some tasks may require your confirmation." The advice is "avoid tasks or schedules that use information or perform actions that you find sensitive". (17094507)
- **Marketing claim.** Spark is "designed to ask you first before performing high-stakes actions like spending money or sending emails". (blog.google)

### 1.6 Claude (Cowork, Claude in Chrome)

- **Modes.** "Manually approve (Manual), formerly 'Ask before acting'", "Automatically approve (Auto)" and "Skip all approvals (Skip), formerly 'Act without asking'". Auto "reviews each action for safety… automatically blocking anything it determines to be unsafe… If Claude keeps running into blocks, it switches back to asking." Auto "is the default mode in the Cowork side panel". (support.claude.com 12902446, 13345190)
- **Site-level grants.** Options are "Allow this action", "Always allow actions on this site" and "Decline". In the Cowork panel they read "Allow all for this website, Allow this time only, or Deny".
- **Still asked with "always allow on this site".** Claude still asks before "Downloading a file", "Entering potentially sensitive information" and "Granting authorizations". In every mode, explicit permission is needed for "Modifying permissions settings".
- **Prohibited outright.** "making purchases, creating accounts… executing trades, permanently deleting files". (12902446)
- **Advice for Auto.** Even in Auto, for "money, messages sent as you, important files — stay close… or consider switching back". (12902446)
- **Plan approval.** In the classic Manual panel, the user approves a plan listing sites. After that Claude "act[s] independently within the outlined parameters". (12902446)
- **Scheduled tasks.** Each task has its own approval mode. "Run now… select 'always allow' for each one. Future runs of that task auto-approve the same tools" (code.claude.com, desktop). Cowork safety advice: "Don't schedule tasks that… send messages on your behalf, make purchases". (support.claude.com 13854387, 13364135)
- **Org control.** "Allow 'Always allow' for connector tools… is off by default". When off, "Allow for all tasks" is greyed out for write-capable connector tools. (13455879)
- **Deletes.** "Claude always asks before permanently deleting files, in any mode." (13364135)

### 1.7 Town

- **Session settings.** "Ask before any changes" is the default. "Always allow safe actions" approves actions "that can't send data outside your account". "Allow all actions" is the third setting. Card options are "Allow once", "Always allow [this action]" (for the rest of the session) and "Allow all actions". "Session permissions reset when you start a new chat." (town.com modes-approvals)
- **Safe vs external.**
  - Safe: labels, archive, drafts, reads, and "Sending an email to yourself".
  - Still asks: "Creating calendar events with attendees (sends invitations)", "Editing calendar events (can notify attendees)" and Slack messages.
- **Per-routine mode.** Routines run as Autonomous, Approval-required or Read-only. A per-tool override can be "Auto", "Ask each time" or "Always allow". (modes-approvals; routines manual)
- **Advice.** "Default to approval-required for new routines. Move to autonomous only after reviewing several runs." Also: "If you find yourself approving the same actions over and over, set the tools you trust to Always allow." (modes-approvals)
- **Per-recipient grant.** The "trusted contacts list" covers specific emails, domains, or `*`, and is assigned per routine as Ask each time / Always allow / Auto. It is "opt-in and off by default". (town.com email; safety)
- **Calendar.** "Calendar changes that create or modify events require your approval by default." (town.com assistant)
- **Auto-hardening.** "When a routine has access to private data, untrusted input, and external communication tools, extra protections kick in automatically." (town.com safety)

### 1.8 Lindy

- **Guardrails per integration.** "Always allow — Writes without asking; Require approval — Asks in Slack before writing; Don't offer — Never writes with this tool." "Reads are never guarded." (docs.lindy.ai)
- **Coverage gap.** "Guardrails apply in shared Slack threads only. Your web app chat, Slack DMs with Lindy, and iMessage and SMS aren't guarded." This matters for any messaging-native agent: the 1:1 channel is unguarded.
- **Granularity limit.** "A guardrail covers every account under an integration".
- **"Always allow" on the card.** It "changes the rule going forward: workspace-wide if an owner or admin clicks it, or just for that person if a member does." (docs.lindy.ai)
- **Ramp-up advice [vendor blog].** "Put anything that sends or posts on Require approval for the first week. Once a week of requests goes by without a denial, switch that integration to Always allow." (lindy.ai blog)

### 1.9 Folk

- **Rule.** "anything that sends, books, buys, or shares something waits for your ok… you just reply. 'yes', 'go', 'send it', 'nah' all work." (folkapps.com/folk.com docs)
- **Explicit instruction counts as approval.** Folk sends refund and cancel emails from the user's Gmail "after the user says send (an explicit 'cancel that' or 'dispute it' counts as the yes)". "folk never moves money and never cancels anything on its own." The bank link is read-only. (folk.com/money)
- **Purchases.** Folk sends "a one-tap checkout link so you control payment", or "on a connected store account it can complete the purchase… For big-ticket items it confirms with you first." (folk.com shopping)
- **Proactive pings.** These are capped by user preference. "folk never sends its own messages overnight (11pm to 7am)."

### 1.10 Pally

- **Terms §6.** "Pally asks for confirmation before external or irreversible actions unless your request or saved permissions already authorize the exact action." Three other cases skip confirmation:
  - "Messages containing wording or facts you directly instruct Pally to send can proceed without another confirmation."
  - "Actions covered by permissions, automations, or auto-send settings you enable can run without confirmation each time."
  - "A teammate's request alone does not authorize external messages from your accounts." (pally.com/terms, 2026-10-08)
- **Groups.** "every approval happens privately in their own chat, never in the group". "Payment wallets, site sign-ins, and the live browser view… are never exposed in a group." Pally asks privately before joining a group. (pally.com/group-chats)
- **Payments.** These run "under the wallet's approval settings". (pally.com/ai)

### 1.11 Fo by Wajo

- **Modes.** "An agent can work in draft-only mode, ask for approval before acting, or handle defined work independently. Wajo Agents are designed to ask before hard-to-reverse actions." (wajo.ai FAQ)
- **Own identity.** "Fo emails from its own address and never sends as you." Purchases use "a single-use card for each purchase". (wajo.ai)
- **Terms.** The terms (24 Jul 2026) only say "Review consequential actions". No approval matrix is published. A third-party claim about a "Terms §5.3 spending limits" clause is **not** in the current terms.

### 1.12 Martin

- **Proactive drafts.** "Martin can proactively draft emails for you and send them on your behalf." The set-up is per topic, with "Draft Reply Instructions". (docs.trymartin.com)
- **Approval.** **No approval step is documented** for the send path. Martin texts and calls others "on your behalf". No permission matrix is published.

### 1.13 Zapia

- **Scheduled messages.** These go out "from your WhatsApp number, exactly as if you had sent it at that moment". The user can "view or cancel all scheduled messages anytime in the Scheduled Messages menu". (zapia.com/schedule)
- **Approval model.** Creating the schedule is the approval. No send-time confirmation is documented.
- **Failure reports [secondary].** A Play Store review reports "wrong group, wrong messages, add its own words", and the vendor reply acknowledges "wrong-group sends".

### 1.14 Poke

- **No approval documentation.** Poke's docs and FAQ publish no approval policy.
- **Release-note signals.** "Fixed a bug where some users got caught in approval loops when drafting emails". Poke "can now encourage users to review recurring automations that haven't been acted upon". (poke.com release notes)
- **Leaked-prompt wiki [secondary, unverified].** Reports that "personal reminders, own calendar" run immediately, while "external emails, data deletion, calendar with invitees" need approval. It also reports that "small, unambiguous edits" can be sent without re-approval. (yopedia)

### 1.15 Instinct

- **Primary sources (terms and privacy only; no help-centre approval doc found).** "You authorize the Services to take Actions on your behalf as the Services may deem are responsive to your Input". The terms appoint the service "as your agent to enter into agreements, commitments or transactions… binding on you". "We may implement safeguards, confirmation requirements… we make no representation or warranty that such safeguards will prevent unintended or erroneous Actions… you remain responsible for configuring any additional safeguards." (instinct.com/terms, 2026-08-26)
- **Privacy policy.** It warns of "unintended payments or communications to outside parties". (instinct.com/privacy-policy)
- **[secondary]** Testers reported an email sent "without first requesting confirmation" and a login using an emailed code without being asked (cctest.ai, instincttasks.com).
- **Not Instinct.** "open-instinct" is a third-party OSS repo, not Instinct. Its approval rules are an implementation pattern only (exact-call hash, 15-minute retry window, bare "yes" accepted only when unambiguous).

---

## 2. Cross-product comparison

### 2.1 Defaults per action class

| Action class | Majority default | Who differs |
|---|---|---|
| Read (mail, calendar, web search) | Auto | Muse asks on "important read actions" and unfamiliar sites. Gemini confirms before browsing tasks. |
| Internal changes (notes, reminders, labels, drafts, own tasks) | Auto | Town's default session asks before any change. Gemini bulk Tasks actions are explicitly auto. |
| Own-calendar write, no attendees | Mixed | Town asks by default. Poke (unverified) and Gemini Tasks are auto. Gemini lists "Scheduling events" and "modifying your data" as confirm. |
| Invites / events with attendees | Ask | Town: "sends invitations" means approval. Poke (unverified) also asks. |
| Send email or message as the user | Ask each time, plus a standing option for exact or recurring cases | Dots allows advance approval for recurring messages. Town has trusted contacts. Pally runs automations and auto-send. Martin's approval is undocumented. Zapia schedules without send-time confirmation. Fo never sends as you. |
| New vs known recipient | Only Town (trusted list) and Dots (approval names the recipient) separate them explicitly | Lindy is per integration only. |
| Purchases / payments | Ask or take over | Dots and Grok: transfers are handed to the user. Claude Chrome prohibits them. Folk uses checkout links (big-ticket confirm). Fo uses a single-use card. Instinct's terms let it bind you. |
| Logins / credentials | Take over, or ask the first time | Dots requires approval "to use a saved login". Gemini needs permission for Password Manager. Grok, ChatGPT and Gemini hand passwords and OTPs to the user. |
| Form submits | Ask | Gemini and ChatGPT site tools ask. |
| Deletes | Ask each time, or prohibited | Claude always asks and Chrome prohibits permanent deletes. Dots asks "each time". Town asks. |
| Scheduled / unattended runs | Runs with the routine's or task's saved grants. Anything outside them waits. | Grok expires unattended approvals in about 10 minutes. Claude warns against unattended sends. Gemini warns about offline schedules. |

### 2.2 Standing-permission granularity

| Granularity | Products |
|---|---|
| Per tool or integration | Town per-tool, Lindy per integration, Muse per connector, Claude "allow for all tasks" |
| Per site | Muse, Claude in Chrome |
| Per recipient or domain | Town trusted contacts |
| Per routine or task | Town routine mode, Muse "for this task" and per scheduled task, Claude scheduled-task always-allow |
| Per session | Town, Muse (blog) |
| Time-bounded | Muse (blog only) |
| Per amount | Fo single-use card, Folk "big-ticket", Pally wallet settings. No product publishes a numeric cap. |
| Rule text (natural language) | Dots Custom Rules, Grok Auto-review rules |

### 2.3 How "always" is granted

- **In-flow, from the approval card:** Grok, Muse, Town, Lindy, Claude.
- **In settings:** Dots Custom Rules, Grok Auto-review, Town tools and trusted contacts, Muse Permissions, Lindy guardrails.
- **From the instruction itself:** Dots "pre-approved", Pally "wording… you directly instruct", Folk "'cancel that'… counts as the yes".

### 2.4 Other mechanics

- **Routines.** The user's confirmation of the routine's tools and mode pre-authorises what runs inside it (Town, Claude, Pally, Dots "assigned recurring tasks can include actions you've authorized"). Actions outside that scope fall back to ask.
- **Automated reviewer.** Grok, Dots and Claude Auto use one. In all three it **can block or escalate but never substitutes for consent where a rule says ask**. Grok: "Ask first wins". Dots: auto-review cannot be overridden by approval, and approval cannot override core requirements. Claude Auto falls back to asking.
- **Expiry.** Grok expires unattended approvals in about 10 minutes and does not expire attended ones. Rift's ADR uses 24 h. No other product publishes an expiry.
- **Learning.** **No primary source documents an automatic "you approved this N times; always allow?" prompt.** The nearest analogues are:
  - Grok's expired card offering "Always allow this in the future".
  - Town's "Always allow [action]" on the card, plus its advice to promote tools you keep approving.
  - Claude's "Run now, then always allow" per scheduled task.
  - Muse's unspecified "learns over time".
  - Lindy's blog rule: one week with no denials, then promote.

  A Rift version would be novel. It should be an **offer**, never an automatic grant.

---

## 3. Recommended permission model for Rift (proposal)

**Status:** this is a proposal. It relaxes ADR-0010 §1 (`outward` "every time"), §6 ("no standing always allow for sending as the user") and §6a (single-use, exact-hash approvals), plus PRD AP-1 and AP-3. DEC-17 belongs to Shaurya, so adopting it needs a new DEC entry and an ADR-0010 revision, or a superseding ADR. The core idea: **an approval can be a scoped capability, not just a single-use token, as long as code binds the scope and re-checks it at execution.** This follows Muse's "strict capabilities, not conversational suggestions".

### 3.1 Default matrix

Legend:
- **auto**: runs, logged.
- **auto+notify**: runs, then tells the user, with undo.
- **ask first time**: asks the first time per scope; the card offers a standing grant.
- **ask each**: asks every time; no standing grant.
- **never**: the tool does not exist in v1.

| Action class | Default | Standing grant allowed? | Notes / precedent |
|---|---|---|---|
| Read: own mail, calendar, memory, web search | auto | n/a | Everyone. Reading untrusted content taints the run (§3.4). |
| Internal: memory, notes, reminders to self, drafts, labels | auto | n/a | Town "safe", Gemini Tasks. Visible in portal. |
| Message to the user themself (brief, nudge) | auto (through the RT-3 proactive gate) | n/a | Town: "Sending an email to yourself… is considered safe". |
| Own-calendar write, **no attendees** (own Google calendar) | auto+notify | n/a | Poke (unverified), Gemini Tasks. Undo in the notice. |
| Shared family calendar: agreed family event or reminder | auto+notify **once the user enables it** | yes, per calendar | Current `household-auto`. Stays opt-in. |
| Calendar change that notifies others (invite, edit or cancel with attendees, accept/decline) | ask first time per recipient set | yes: per contact or household; per routine | Town treats these as external. A grant for "household members" covers spouse invites. |
| Email as the user, **user dictated** the wording and recipient in this turn, to a **known** recipient | auto (show "sending…" with a short undo-send delay) | n/a | Pally terms, Folk "'cancel that' counts as the yes", Dots "pre-approved". **"Dictated" is a code check, not a model judgement.** The recipient address (or a contact the code resolves unambiguously) and the full body must appear verbatim in the triggering message from the verified identity, in the same turn, and the turn must be untainted. If any of these fail, the action gets a card. **A new recipient always wins**: dictated email to a new address still asks (row below). |
| Email as the user, **Rift composed it** | ask each, **unless** a trusted-recipient grant or routine grant covers it | yes: per recipient or domain, per routine, optionally time-bounded | Town trusted contacts, Dots recurring advance approval. Default: none granted. |
| Email to a **new** recipient (never emailed by the user, not in contacts) | ask each | **no** | Dots: "Approving one message does not give… ongoing permission". |
| WhatsApp from the Rift number to a known person who has messaged Rift (household member, linked parent) | ask first time per recipient | yes: per recipient, per routine | Pally-style. Reply-first still applies. |
| WhatsApp to an identity that has **not** messaged Rift | **never** | **no** | ADR-0002 hard rule (ban risk), not a default. |
| Post into a group | ask each; asked in private; never proactive | routine-scoped only, for a group the user named | ADR-0002, Pally. |
| Use a saved login (vault) | ask first time per site | yes, per site | Dots, Gemini, Claude. ADR-0017 already does this. |
| Browser form submit that sends, books, posts or changes settings | ask each; per-site grant allowed only for **booking** on sites the user named | per site plus routine | Gemini, ChatGPT site tools. |
| Bookings with **no payment** (restaurant table, appointment) | ask first time per site or merchant | yes | Muse per site, Claude per site. |
| Purchases / payments | never (payment links only) in v1 | no | Dots and Grok hand off, Claude prohibits, Folk uses links. Later: amount-capped, single-use card (Fo). |
| Deletes of external data | never in v1, then ask each | no | Claude, Dots, Town. |
| Account settings, permission or auth grants, password changes | never; the user does it | no | Dots hand-off, Claude "Granting authorizations". |
| Unattended or scheduled run: action **outside** its routine grant | ask (approval expires in 2 h or at the next brief; expiry never executes) | via the expired-item offer only (§3.3) | Grok ~10 min expiry for unattended work; Claude scheduled runs stall until approved. |
| Changing Rift's own permissions or grants | only from the user's verified chat or portal; never by the model | n/a | Claude "Modifying permissions settings" always asks. Dots can propose rules but needs approval. |

### 3.2 Standing-grant types and scopes

Each grant is a row with these fields, evaluated by code (not the model) at execution:

- `principal`: the user.
- `tool_class`: e.g. `email.send`, `calendar.invite`, `wa.send`, `vault.login:site`, `browser.book:site`.
- `account`: which Gmail or calendar.
- `scope`: one of:
  - `recipient_set`: specific contacts, the household, a domain.
  - `site`.
  - `routine_id`.
  - `calendar_id`.
- `content_bounds` (optional): template or topic, max recipients, no attachments.
- `expires_at`: default per type, see below.
- `max_uses` (optional).
- `created_via`: `card | chat | portal | routine_confirm`.
- `source_approval_id`.

Grant types:

1. **Once.** The current exact-hash approval (ADR-0010 §6a), unchanged.
2. **For this task.** Covers the same tool class and recipient set until the task completes or 24 h passes. This is Muse "Allow for this task" and Town session grants.
3. **Per recipient.** "Always OK to email/invite Priya" or "anyone in my household". This is Town trusted contacts. Default expiry is **90 days**, renewable in one tap from the brief. Household-member grants can be non-expiring.
4. **Per site.** Vault login and no-payment bookings on that site. This is Muse and Claude per site.
5. **Per routine.** Created when a routine is confirmed (§3.3).
6. **Time-bounded.** "OK for the next 2 hours / this weekend". This is the time-bounded grant in Muse's blog.

How users grant "always":

- **From the approval card:** Approve once / Approve + always for {recipient | site} / Edit / Cancel. The "always" option names its scope in plain words, e.g. "Always OK to email Priya Shah from you@example.com", never a bare "always".
- **In chat:** "you can always email Ms Tan". Rift confirms the parsed scope back as a card, and the grant becomes active only on the user's verified YES.
- **In the portal:** a grants ledger with list, edit, expiry and one-tap revoke. Grants also appear in the weekly brief.

### 3.3 Routine confirmation pre-authorises its actions

- **What the card shows.** The routine confirmation card already shows trigger, inputs, exact action, destination and quiet hours (PRD RT-1). It should also list each outward action the routine may take, with its fixed recipients and a content template or topic. One YES creates a **routine grant** scoped to that routine id, those tools, those recipients and those content bounds.
- **Runs inside the scope.** Runs within the grant execute without asking (**auto+notify**, with an undo window where the action is reversible, e.g. delayed email send). This follows Town routine modes, Claude scheduled-task always-allow, Pally automations, and Dots "assigned recurring tasks can include actions you've authorized".
- **What falls outside.** Anything outside the grant becomes a normal approval. That covers a new recipient, a different tool, content outside its bounds, a payment, or a tainted run.
- **Expiry for unattended approvals.** Approvals raised by unattended runs expire **short**: 2 hours or at the next brief, whichever comes first. Expiry never executes. The expired item lands in the next brief with "Always allow for this routine?", an offer that does **not** run the expired action. This follows Grok's ~10 minutes and its expired-card offer. Rift's 24 h stays for chat-initiated approvals.
- **First run.** Run the routine once in **preview**: show what it would send, the user approves, then it goes live. This is Town's "Move to autonomous only after reviewing several runs" and Claude's "Run now".
- **Editing.** Editing a routine's recipients or tools invalidates its grant. The user re-confirms only the diff.
- **Relation to ADR-0010 §4.** A confirmed routine grant **counts as the user's message in the loop** for actions inside its scope. The user has already approved the trigger, recipients, tool and content bounds. That is the founder's ask. It does **not** count when untrusted content shapes the outward action (§3.3a).

### 3.3a Decision needed: routines triggered by untrusted content

**The conflict.** The flagship routine trigger in PRD RT-1 is "new school email", and a school email is untrusted content. Under a strict taint rule (§3.4), every outward action from such a routine falls back to asking. The lenient routine grant would then never apply to the routine families care most about. Harshith and Shaurya should pick one option:

**Option A: strict (matches Muse tainted egress and Town's trifecta hardening).**
- A routine triggered by untrusted content may only take internal actions, write to the user's own calendar, write agreed family events (if `household-auto` is on) and message the user.
- Anything outward (invite, email, WhatsApp to another person) asks, with a 2 h expiry.
- Pros: simplest, and no new attack surface. Cons: "forward the school circular to my spouse every time" still asks every time.

**Option B: typed slots (proposed default if leniency is the priority).**
- A routine grant still applies to an untrusted-triggered run only when the untrusted content fills **typed, validated slots** in a **fixed template** sent to **fixed recipients** named at routine confirmation. Examples:
  - date and time, parsed and range-checked;
  - event title, ≤ 60 chars, no URLs, phone numbers or email addresses;
  - a choice from a fixed enum.
- Code extracts and validates the slots, and code renders the template. The model never writes free text into the outward message.
- Any free text from the email in an outward message, any URL or attachment, any recipient taken from the email, or any slot that fails validation means **ask**.
- Auto-review still runs, and a flag means ask.
- Example: "When school emails a date change, update the family calendar and WhatsApp my spouse 'School event {title} moved to {date} {time}'" runs without asking (the spouse must already have messaged Rift, per reply-first). "Forward the circular to my spouse" asks.

Under either option, the untrusted email can never add recipients, change the tool, or change the template.

### 3.4 Guardrails that stay non-negotiable

| Guardrail | Why | Who keeps it |
|---|---|---|
| Untrusted-content taint: if any untrusted content (email body, forward, group message, web page) is in the run's context, standing grants for outward tools **do not apply**; it falls back to ask. The only exception is typed slots under Option B (§3.3a), if chosen | Prompt injection is how a grant gets abused | Muse tainted egress; Dots "does not grant permission on its own"; Town auto-hardening on the trifecta; ADR-0010 §4 |
| Auto-review runs before every outward action, **including** granted ones. It can downgrade to ask, never upgrade to allow | A reviewer is a filter, not consent | Grok "Ask first wins"; Dots; Claude Auto falls back to ask |
| Approvals and grants decided by code from a verified identity, bound to scope and re-checked at execution | The model cannot mint consent | ADR-0010 §6a; Muse Sentinel; Muse dialog outside the chat |
| No WhatsApp first contact, ever | Ban risk and consent | ADR-0002 (Rift-specific) |
| New-recipient email always asks, even if the user dictated it | A sent email cannot be recalled, and a wrong or spoofed address is the cheapest injection payoff | Dots "Approving one message does not give… ongoing permission" |
| No payments, external deletes, account or auth changes in v1; credentials and OTPs handed to the user | Irreversible or account-takeover risk | Dots and Grok hand-off; Claude prohibits purchases and permanent deletes; Gemini takeover |
| Approvals never asked or settled in a group; never proactive in groups | Others can see and reply | Pally; ADR-0002 |
| Grants are visible, scoped in plain words, expiring, revocable | "Always allow" turned out broader than users thought | Muse Marketplace case [secondary]; Lindy's account-wide guardrails |
| Rift sends WhatsApp as itself (Rift number), not as the user | Accountability and ban isolation | Fo "never sends as you"; ADR-0002 |
| Every grant, use, and denial is an `audit_event` | Undo, trust, debugging | Muse activity log, Town approvals page |

### 3.5 Learning grants safely

1. **Offer, never auto-grant.** After the user approves the **same tool class and same recipient (or site)** unedited **3 times within 30 days**, the next card adds a line: "You've approved emails to Ms Tan 3 times. Always OK to email her from you@example.com?" Accepting creates a per-recipient grant (90-day expiry). Nearest precedents are Town's "if you find yourself approving the same actions over and over" and Lindy's "a week… without a denial".
2. **Signals that reset the counter.** An edit before approving, a cancel, or an undo-send all reset it.
3. **Never offered for:** new recipients, payments, deletes, groups, tainted runs, or any `never` class.
4. **Declines are remembered.** If the user says no to the offer, don't re-offer for 60 days.
5. **Pruning.** Grants unused for 90 days expire. Usage shows in the weekly brief ("Rift emailed Ms Tan twice under your standing OK").
6. **No grant from memory or imports.** Imported or inferred facts never create grants. This matches PRD ON-10: "Imported facts never activate routines or permissions".

### 3.6 Net effect versus the current ADR-0010

| What changes | Current ADR-0010 | Proposal |
|---|---|---|
| Asks once, then standing grant | Every outward action asks every time | Recurring family invites, emails to trusted recipients, routine-driven sends, saved-login use and bookings on trusted sites |
| User-dictated sends | Ask | Execute immediately, but only to known recipients, with the body and recipient verbatim in the user's message (code-checked) and the turn untainted |
| Untrusted-triggered routines | Ask | Option A (still ask) or Option B (typed slots run without asking); decision needed (§3.3a) |
| Unattended approvals | 24 h expiry | 2 h or next brief |
| Unchanged | | Taint, auto-review, code-decided consent, WhatsApp reply-first, no payments, deletes or account changes, private approvals |

---

## 4. Sources (all accessed 2026-10-11)

| # | Source | URL | Type |
|---|---|---|---|
| 1 | Meta AI Research, "How We Built Safety Into Muse" (2026-09-08) | https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse | primary |
| 2 | Meta Newsroom, "Introducing Muse" | https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/ | primary |
| 3 | Meta Help Centre, "How Muse works with your guidance and approval" | https://www.meta.com/help/artificial-intelligence/1385290430137537/ | primary |
| 4 | xAI, Grok Bot "Approvals, security, and privacy" (updated 2026-10-06) | https://docs.x.ai/grok-bot/approvals-security-and-privacy | primary |
| 5 | OpenAI Help, "Getting started with your dot" | https://help.openai.com/en/articles/20001530-getting-started-with-your-dot | primary |
| 6 | OpenAI Help, "Dots privacy, security, and safety FAQs" | https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs | primary |
| 7 | ChatGPT Learn, "Control your dot" | https://learn.chatgpt.com/docs/dots/controls | primary |
| 8 | ChatGPT Learn, "Tasks and memory" | https://learn.chatgpt.com/docs/dots/tasks-and-memory | primary |
| 9 | OpenAI, ChatGPT agent system card (watch mode, confirmations) | https://deploymentsafety.openai.com/chatgpt-agent/watchmode | primary |
| 10 | OpenAI Help, "ChatGPT agent" | https://help.openai.com/en/articles/11752874-chatgpt-agent/ | primary |
| 11 | OpenAI Help, "Using site tools in the ChatGPT desktop app" | https://help.openai.com/en/articles/20001423-using-site-tools-in-the-chatgpt-desktop-app | primary |
| 12 | Google Help, "Use Gemini Spark to manage your tasks & workflows" | https://support.google.com/gemini/answer/17094507?hl=en | primary |
| 13 | Google Help, "Ask Gemini in Chrome to complete tasks… auto browse" | https://support.google.com/gemini/answer/16821166?hl=en | primary |
| 14 | Google Canada blog, "Introducing Gemini Spark" | https://blog.google/intl/en-ca/products/explore-get-answers/introducing-gemini-spark-your-247-personal-ai-agent-in-canada/ | primary |
| 15 | Claude Help, "Claude in Chrome permissions guide" (2026-08-12) | https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide | primary |
| 16 | Claude Help, "Get started with Claude Cowork" | https://support.claude.com/en/articles/13345190-get-started-with-claude-cowork | primary |
| 17 | Claude Help, "Use Claude Cowork safely" | https://support.claude.com/en/articles/13364135-use-claude-cowork-safely | primary |
| 18 | Claude Help, "Schedule recurring tasks in Claude Cowork" | https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork | primary |
| 19 | Claude Help, "Use Claude Cowork on Team and Enterprise plans" | https://support.claude.com/en/articles/13455879-use-claude-cowork-on-team-and-enterprise-plans | primary |
| 20 | Claude Code docs, desktop scheduled tasks | https://code.claude.com/docs/en/desktop-scheduled-tasks | primary |
| 21 | Town Docs, "Modes & Approvals" (2026-06-12) | https://www.town.com/docs/safety/modes-approvals | primary |
| 22 | Town Docs, "Trust & Security" | https://www.town.com/docs/safety | primary |
| 23 | Town Docs, "Email" (trusted contacts) | https://www.town.com/docs/using-town/email | primary |
| 24 | Town Docs, "Assistant" | https://www.town.com/docs/using-town/assistant | primary |
| 25 | Town Docs, routine manual configuration | https://www.town.com/docs/routines/custom-routines/manual | primary |
| 26 | Lindy Docs, "Integrations" (guardrails) | https://docs.lindy.ai/integrations/overview | primary |
| 27 | Lindy blog, "How to Create a Slack Bot" | https://www.lindy.ai/blog/create-slack-bot | primary (vendor blog) |
| 28 | folk docs, "talking to folk" | https://www.folkapps.com/docs/talking-to-folk | primary |
| 29 | folk, "folk money" | https://www.folk.com/money | primary |
| 30 | folk, AI shopping agent | https://www.folk.com/use-cases/ai-shopping-agent | primary |
| 31 | Pally Terms of Service (2026-10-08) | https://pally.com/terms | primary |
| 32 | Pally, "Pally in group chats" | https://pally.com/group-chats | primary |
| 33 | Pally, "What is Pally?" | https://pally.com/ai | primary |
| 34 | Wajo homepage and FAQ (Fo) | https://wajo.ai/ | primary |
| 35 | Wajo Terms of Service (2026-07-24) | https://wajo.ai/terms | primary |
| 36 | Martin Docs, "Proactive Drafts" | https://docs.trymartin.com/background-tasks/proactive-drafts | primary |
| 37 | Martin Docs, "Introduction" | https://docs.trymartin.com/introduction | primary |
| 38 | Zapia, "Schedule Messages on WhatsApp" | https://zapia.com/schedule?lang=en | primary |
| 39 | Zapia, Google Play listing and developer reply | https://play.google.com/store/apps/details?id=com.brainlogic.zapia&hl=en_GB | secondary (user reviews), snippet only |
| 40 | Poke Docs, Release Notes | https://poke.com/docs/release-notes | primary |
| 41 | Poke FAQ | https://poke.com/faq | primary |
| 42 | yopedia, "Poke (AI assistant)" (leaked-prompt summary) | https://yopedia.yolog.dev/wiki/poke-ai-assistant | secondary, unverified, snippet only |
| 43 | Instinct Terms of Service (2026-08-26) | https://instinct.com/terms | primary |
| 44 | Instinct Privacy Policy | https://instinct.com/privacy-policy | primary |
| 45 | CCTest, "Instinct… trust problem" | https://cctest.ai/en/articles/instinct-s-rise-highlights-the-trust-problem-facing-personal-ai | secondary, snippet only |
| 46 | instincttasks.com, "Find an apartment" (login without asking report) | https://instincttasks.com/tasks/find-an-apartment/ | secondary, snippet only |
| 47 | open-instinct PERMISSIONS.md (third-party OSS, not Instinct) | https://github.com/mariagorskikh/open-instinct/blob/main/docs/PERMISSIONS.md | secondary (pattern only), snippet only |
| 48 | The Next Web, Muse "Allow Always" address case | https://thenextweb.com/news/meta-muse-private-messages-denial-jason-aten | secondary, snippet only |
| 49 | Rift ADR-0010, ADR-0002, ADR-0017, ADR-0018, PRD | /Users/thatsmeadarsh/myprograms/rift-app/docs/ | internal |
