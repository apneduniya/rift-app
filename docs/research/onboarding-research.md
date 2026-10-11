> Status: Research · 2026-10-11

# Onboarding research: Poke teardown, competitor flows, best practice and a recommended Rift v1 flow

Research input for ON-0 … ON-9, FR-1 … FR-8 ([PRD](../product/prd.md)), [ADR-0015](../adr/0015-identity-and-onboarding-linkage.md), [ADR-0011](../adr/0011-portal-web-app.md) and [ADR-0009](../adr/0009-google-integration.md). ADRs decide; this page recommends.

Source tags follow [competitors.md](competitors.md): **[V]** verified on a primary page on 2026-10-11, **[N]** team Notion capture (Agent Flow Maps, Agent Onboarding Flows, 9–10 Oct 2026), **[S]** secondary (press, review, social post), **[U]** unverified. All [V] web sources were opened on 2026-10-11 for this page. No personal data appears here. The PNG/PDF attachments shared with the team were reviewed; only the "Agent Flow Maps (Copy)" PDF is about onboarding (same content as the Notion page). The other images and PDFs show unrelated projects and were not used.

Constraints taken as decided (from the brief and the ADRs):

- WhatsApp only in v1, one shared Rift number (Baileys). Rift never messages a number that has not messaged Rift first. Phone proof is a **reverse OTP**: the user sends a prefilled code from WhatsApp.
- "Continue with Google" at sign-up asks for Calendar + Gmail read up front (Town-style). Granular consent means partial grants. Gmail is restricted: the unverified-app warning shows and a 100-user lifetime cap applies until verification.
- No passkeys and no web chat in v1 (decided 2026-10-11). WhatsApp is the only chat surface; the portal is for setup and controls.
- **Google sign-in is required for every user, in both orders** (decided 2026-10-11). A WhatsApp-first user's onboarding is incomplete until Google is linked. Google sign-in is the one non-WhatsApp way back in.
- The reverse-OTP code is 8 base32 characters (40 bits), single use, 15-minute TTL (decided 2026-10-11).
- Users connect their own Claude or ChatGPT/Codex plan through the provider's sign-in page.
- Optional "bring your logins" (password CSV import) in the portal.
- Invite-only closed beta.

---

## 1. Poke onboarding teardown

Poke publishes no step-by-step onboarding guide, and no usable YouTube walk-through was found. The step table is therefore the team's own sign-up on 9 Oct 2026 [N], checked against Poke's site and release notes [V] and against press, reviews and X posts [S]. Personal details from the test sign-up are not reproduced.

**Where Poke is today.** Home page: "Meet Poke, your new favorite contact" / "Proactive, private, personal, and right in your texts" / one button "Get Started" / "Get started with just a text"; a banner says "Poke is joining Cognition" [V poke.com]. Bouncer and waitlist ended on 19 Mar 2026: "Poke is now generally available without a bouncer or waitlist" [V release notes]. Sign-up with a Microsoft account email was added 12 Dec 2025 [V]. On 2 Feb 2026 Poke added Telegram "as an alternative to WhatsApp while it is temporarily unavailable" [V]; the home page still lists "Messages, WhatsApp, Telegram" [V]. Apple Messages since 4 Jun 2026, "the first and only AI product to be verified on the platform" [V]. Pro US$19/mo; Ultra US$199/mo includes "Poke Human" [V release notes, pricing]. TechCrunch (8 Apr 2026): "You simply visit Poke.com, click 'Get Started,' and enter your phone number" [S].

| # | Step | What happens | Tone and notes |
|---|---|---|---|
| 1 | Home page | One promise, one "Get Started" button; the picture is a text chat [N][V] | Confident and short. Shows the chat, not a feature list |
| 2 | First name | Asks only the first name [N] | Easy first win |
| 3 | What should Poke handle? | One-tap chips: Email, Calendar, Reminders, Daily Brief and 11 more; progress dots [N] | The "what can I take off your plate" question, as chips |
| 4 | Phone number | User types the number; no skip; a human check guards the step [N]. Confirmed by TechCrunch [S] | Number comes after two easy steps |
| 5 | Code | Poke sends a code by text; the user types it [N] | Forward OTP. Rift cannot copy this: it would message the number first |
| 6 | Connect email | Gmail or Outlook; "Set up later" skip; pop-up window [N] | Optional, before the chat |
| 7 | Google consent | Poke's own Google app; one request for Gmail, Calendar and Contacts [N] | Wide ask in one go |
| 8 | Paid plan offer | Pro US$19 and Ultra US$199 a month, Ultra preselected, "Not now" skip [N]; prices match the pricing page [V] | Money before the first message: avoid |
| 9 | Handoff | iPhone: QR code to open Apple Messages; other phones: text a US number. The user sends the first message [N] | Same "user messages first" rule as Rift; no WhatsApp option on this screen |
| 10 | First message | A reviewer (Sep 2025, during the bouncer era) reports a short greeting, "why do you want this", a warning she "probably wouldn't make the cut", and Poke saving itself as a contact card [S Srivatsa]. Poke used her inbox to roast her [S Srivatsa; S Shlok: "watching an AI rifle through your email inbox before weaponizing that knowledge to roast you"] | Lowercase, blunt, playful; a leaked prompt tells it to answer "hi" with something like "what's up", not "How can I help you today?" [S composio, prompt unverified] |
| — | Price haggling (retired) | In beta, users negotiated their monthly price, "between $10-$30" per Poke [S TechCrunch]; reports range from US$0.01 to US$29 [S X posts, Substack] | Ended with general availability on 19 Mar 2026 [V] |
| — | How it knows the user | Not documented by Poke. Clone authors guess Gmail people search plus web search [S composio] | [U] — do not copy without a privacy review |

**Borrow:** one promise and one button; tap chips instead of typing; the first message written for the user; a first reply that already knows something true about them; a human voice; the contact card (Rift's first reply can include a vCard so "Rift" is saved by name).
**Do not borrow:** a typed number plus a texted code (breaks Rift's rule and fails WCAG 3.3.8 if the code must be typed); nine web steps before value; a price screen before the first chat; a wide first Google ask (Contacts is not needed on day one); roasting the user from their inbox (the ICP is 30–50-year-old parents, and FR-6 bans guesses about private topics); background web searches on the user.

---

## 2. Competitor onboarding comparison

From the Agent Flow Maps captures (9–10 Oct 2026) [N] and [competitors.md](competitors.md). "AI-plan connect" = the user brings their own Claude/ChatGPT plan; no competitor observed does this.

| Product | Steps to first value | Phone verification | Google consent timing | AI-plan connect |
|---|---|---|---|---|
| Poke | 9 web steps, then first text [N] | Typed number + texted code [N][S] | In web setup, before chat; Gmail, Calendar, Contacts | No |
| Town | Google sign-up, 8-step wizard; 3 routines on by default; profile from mail (>2.5 min) | Typed number + 6-digit code sent on WhatsApp | First tap (sign-up); Gmail, Calendar, Drive | No |
| Folk | 3 taps on a web chat, prefilled WhatsApp text; 2 reminders after 3 messages | Reverse: user sends prefilled text with code | Only when asked; one link in chat; wide (Drive, Tasks, Contacts) | No |
| Tomo | Pick one of two first messages, send it | Reverse: text with hidden code | Not captured | No |
| Pally | One button opens messages with "Hey Pally!" + code | Reverse: text with code | Not captured | No |
| Fo (Wajo) | Sign-up, Gmail+Calendar on screen 2; six tasks 15 s later | Reverse: user texts a 6-digit code from a QR | Screen 2; Gmail, Calendar, Drive, Meet | No |
| Lindy | Sign-up, Slack, phone, email; first task starts itself; "Lindy sends you your first message, already personalized with context from your email and calendar" [V docs] | Observed: scan QR, send one text [N]. Docs: "verify with a confirmation code" [V] | Step 3, skippable; Gmail and Calendar | No |
| Instinct | Phone sign-in, link WhatsApp; 4 reminders after 3 messages, nothing connected | Typed number + SMS code | Only when a task needs it | No |
| Luzia | One wa.me link with "hola"; 1 reminder after 3 messages | None (WhatsApp sender is the identity) | Only when asked; Gmail + Calendar only | No |
| Martin | Sign-up, 3 survey taps, paywall with no skip | After payment (not reached) | After payment | No |
| Zapia | Own app; chat visible before sign-in | App sign-in | Not captured (CASA Tier 2 passed) | No |

---

## 3. Best-practice checklist

Every row was checked against the primary page on 2026-10-11 [V]. Quotes are verbatim.

| # | Practice | What the source says | Rift application |
|---|---|---|---|
| 1 | Let the user send the first message from a click-to-chat link | WhatsApp: "Use `https://wa.me/whatsappphonenumber?text=urlencodedtext`… The pre-filled message will automatically appear in the text field of a chat." Number in full international format; omit zeroes, brackets, dashes and plus signs. Works "on both your phone and WhatsApp Web" ([click to chat](https://faq.whatsapp.com/5913398998672934), [link from another app](https://faq.whatsapp.com/425247423114725)) | S4: `https://wa.me/<number>?text=Hi%20Rift!%20My%20code%20is%20K7QM-4F2X`. Nothing is sent until the user presses send, so the user always messages first |
| 2 | Explain why before Google asks | "provide a justification to the user before you request authorization" ([OAuth 2.0 policies](https://developers.google.com/identity/protocols/oauth2/policies)); "Clearly explain why your application needs the requested permission, what you'll do with the user's data" ([granular permissions](https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions)) | S2 priming screen before S-Google |
| 3 | Ask for the fewest scopes; ask in context; justify any bundle at sign-in | "You must only request the smallest set of scopes that are necessary"; "Where possible, you must ask for scopes in context with incremental authorization" (policies). "You should avoid asking for multiple scopes at sign-in, unless it is essential for the core functionality of your app" (granular permissions) | Up-front Calendar + Gmail read is a deliberate exception: the morning brief and first run are the core function (ADR-0009 §2). The verification submission and S2 copy must say so. Everything else (`gmail.send`, extra accounts, Contacts) is asked later, in context, with `include_granted_scopes=true` ([web server flow](https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth): the new token "will also cover any scopes to which the user previously granted") |
| 4 | Handle partial grants | Granular screens appear when an app requests "both Sign-In and non-Sign-In scopes"; "the application must check what scopes are granted… and can't assume users grant all requested scopes" (granular permissions). A declined scope may be re-requested only "after the user clearly indicates an intent to use the feature" (policies) | §4.4 matrix. No re-ask on a timer; only when the user asks for a mail or calendar task |
| 5 | Plan for the unverified-app screen and the user cap | Unverified apps with sensitive or restricted scopes may show an "unverified app" screen and are limited to "100 new users in total" ([unverified apps](https://support.google.com/cloud/answer/7454865)); "The user cap applies over the entire lifetime of the project, and it cannot be reset or changed" ([user cap](https://support.google.com/cloud/answer/15549945)). Neither page says whether revoking frees a slot | Invite check before Google; S2 warns about the screen; `signup_gmail` flag off once the wave fills |
| 6 | Keep onboarding short; teach in context | "avoid creating app onboarding whenever possible"; instruction "should be brief, optional"; "it's often more effective to train users by showing them tips in context"; "we don't recommend deck-of-cards onboarding" ([NN/g, 2020](https://www.nngroup.com/articles/mobile-app-onboarding/)) | Four web screens in path A; no tour; teach through the first chat |
| 7 | Prime each permission at the moment it is needed | "Whenever possible, initiate a permission request when the user selects a feature that requires that permission"; "The best permission requests communicate the rationale behind the request"; after a denial, "clearly explain why that functionality can't be used" and link to where to change it ([NN/g, 2019](https://www.nngroup.com/articles/permission-requests/)) | S2, S5, S6; partial-grant messages name the missing feature and give one link |
| 8 | Do not force an account before value — and when you must, make it one tap | Baymard (checkout): "42% of sites ask users to create an account at the beginning"; early account prompts made participants "hesitate and stop" ([Baymard, 2023](https://baymard.com/blog/delayed-account-creation)) | Rift requires Google, which runs against this. Mitigation: a single "Continue with Google" tap (no password, no form), the first read running during sign-up, and in path B a quick win before the Google link |
| 9 | Mobile forms: right keyboard, visible labels | Use `type`/`inputmode`/`autocomplete` to invoke the right keyboard and disable autocorrect and auto-capitalisation where wrong ([Baymard touch keyboards](https://baymard.com/labs/touch-keyboard-types)); never use inline labels as the only label ([Baymard inline labels](https://baymard.com/research-articles/mobile-forms-avoid-inline-labels)) | Invite-code field: `autocapitalize="characters"`, `autocorrect="off"`, `autocomplete="one-time-code"`, visible label, accepts lowercase and missing hyphen |
| 10 | Accessible authentication | SC 3.3.8 (AA): no "cognitive function test"; "A service that requires manual transcription of a verification code is not compliant" — paste must work ([Understanding 3.3.8](https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum.html)) | Reverse OTP needs no typing. Claude code field accepts paste; Codex device code gets a Copy button |
| 11 | Redundant entry | SC 3.3.7 Redundant Entry is **Level A** in WCAG 2.2 ([What's new in 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)) | Never re-ask facts from Google (FR-8); prefill name and email from Google |
| 12 | Target size and focus | SC 2.5.8 (AA): targets "at least 24 by 24 CSS pixels" unless spaced ([Understanding 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)); SC 2.4.11 Focus Not Obscured (AA) | 44 px buttons; sticky bottom CTA must not cover the focused field |
| 13 | Contrast | SC 1.4.3 (AA): 4.5:1 for normal text, 3:1 for large text ("at least 18 point or 14 point bold"); thresholds are not rounded ([Understanding 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)); 3:1 for UI components (SC 1.4.11) | §6.1: `brand-green` text fails; `brand` passes |
| 14 | Short-lived, single-use links and codes | ADR-0015 §2, §4 ([OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/)) | 40-bit code, 15-minute TTL; links 10–15 minutes, hashed, single use |
| 15 | Sign in to the AI provider only through the provider's own flow | Anthropic: "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users… developers may not collect, store, or intermediate Claude.ai credentials or session tokens." It does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code", under the Commercial Terms ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). OpenAI: device-code login must first be enabled in "ChatGPT security settings"; tokens are cached in `~/.codex/auth.json` ([Codex auth](https://learn.chatgpt.com/docs/auth)) | See §4.4 and §7 item 3 — this constrains how S6 may work |

Gap: no authoritative source was found for a numeric "time to first value" target. The working target here is the team's market observation: a useful result within three user messages (Folk, Instinct [N]).

---

## 4. Recommended Rift v1 onboarding flow

### 4.1 The two orders

**(A) Google first on the web, then WhatsApp reverse OTP.** Invite check → priming → "Continue with Google" (sign-in + Calendar + Gmail read in one consent) → the first read starts in the background → "Say hi to Rift on WhatsApp" (wa.me with a code) → everything after that happens in chat.

**(B) WhatsApp first, then a Google link in chat.** "Say hello" on the website (or a direct message to the number) → the inbound message proves the number and checks the allowlist → a useful result with nothing connected (ON-5) → a **required** signed link in chat opens Google sign-in and consent (ON-6) → the first read → results in chat. Until Google is linked, setup is incomplete.

```mermaid
flowchart TD
  start["Invite link or rift website"] --> inv{"Invite code or invited email valid?"}
  inv -->|"No"| wait["Waitlist page. Nothing stored"]
  inv -->|"Yes"| pick{"Entry chosen"}

  pick -->|"A. Continue with Google - default"| prime["Priming screen: what Rift reads and why, unverified-app warning explained"]
  prime --> goog["Google consent: sign-in, Calendar, Gmail read"]
  goog -->|"Cancelled or denied"| retryA["Back on priming screen: try again, or start on WhatsApp instead"]
  retryA --> pick
  goog -->|"Granted, maybe partial"| scopes["Read granted scopes. Server re-checks invite. Not invited: revoke token, waitlist"]
  scopes --> read["First read starts in background: Calendar first, Gmail if granted"]
  read --> waA["Say hi on WhatsApp: wa.me with prefilled 8-character code"]
  waA -->|"Message with valid code arrives"| bindA["Number proved and bound to the Google account"]
  waA -->|"Never sent"| emailA["Setup incomplete. Resume email from Rift domain. Rift never messages the number"]
  emailA --> waA
  bindA --> chat["Chat: welcome, results of first read, short questions only for gaps"]

  pick -->|"B. Say hello on WhatsApp"| waB["wa.me with prefilled 8-character code, or user messages the number"]
  waB -->|"Inbound message"| allow{"Allowlisted number or valid code?"}
  allow -->|"No"| once["One polite reply with waitlist link"]
  allow -->|"Yes"| quick["Quick win with nothing connected: a reminder from the first messages"]
  quick --> linkG["Required step: signed link in chat opens Google sign-in and consent"]
  linkG -->|"Granted, maybe partial"| readB["Google linked. First read starts"]
  linkG -->|"Declined or ignored"| incB["Setup incomplete. Limited chat only. One reminder when a task needs Google"]
  incB --> linkG
  readB --> chat

  chat --> plan["Connect your AI plan: provider's own sign-in"]
  plan -->|"Connected"| routines["Propose 1 to 2 routines with reasons. Nothing runs until confirmed"]
  plan -->|"Later"| routines
  routines --> done["Done. Daily use in WhatsApp. Portal for controls"]
```

### 4.2 Comparison

| Criterion | A. Google first | B. WhatsApp first |
|---|---|---|
| Matches decided direction | Yes. PRD ON-0 and ADR-0015 §2a make it the default from the website | Yes, as the second entry (ON-1, ON-6) |
| Morning brief on day one | Yes. The read starts during sign-up and finishes while the user goes to WhatsApp | Only after the user taps the Google link, often later or never |
| Invite gate | Easy. Checked on the web before any Google screen, so no wasted grant against the 100-user cap | Easy. Checked on the first inbound message (ADR-0015 §3) |
| Non-WhatsApp sign-in (ON-8a, Google required) | Done at step one | Done only when the user taps the Google link; until then setup is incomplete and the user has no way back in if the number is lost |
| First-screen fear for a 45-year-old | Higher. Google's "unverified app" warning and a mail permission arrive before any value | Lower. The user is chatting within one tap and gets a result before any permission |
| Time to first value | About 4 taps to a running read; the first chat message lands with real calendar facts | About 2 taps to a first reply; a reminder after 3 messages; calendar facts only after the Google link |
| Phone handoff | The browser tab is left behind when wa.me opens the WhatsApp app. Everything after must run in chat | Natural. The user is already in WhatsApp; the Google link opens a browser and returns to chat |
| Abandonment | If they stop before WhatsApp, Rift can only email them (it must never message the number first). With no web chat, they get no help at all until they message | If they stop before Google, Rift may remind them in the existing chat, at most once per task that needs Google |
| Proven pattern | Town, Fo (mail first; profile or tasks from mail) [N] | Folk, Luzia, Instinct, Pally, Tomo (message first; Google when a task needs it) [N] |

### 4.3 Recommendation

**Use A as the default website entry and keep B as a supported entry, with three changes to A.**

1. **Put the invite check and a priming screen before Google.** The unverified-app cap counts every user who grants a restricted scope ([Google user cap](https://support.google.com/cloud/answer/15549945)); a non-invited grant would waste a slot and show a scary screen for nothing. Ask for the invite code or invited email first, pass the email as `login_hint`, then open Google. Keep the server check after the callback (revoke the token, store nothing) as a backstop. Whether a revoked grant still counts towards the cap is not documented; treat every grant as a used slot until Google confirms otherwise.
2. **End the web flow at "Say hi on WhatsApp".** On a phone, wa.me opens the WhatsApp app and the browser tab is effectively gone. The first-run results, the short questions, the AI-plan link and the routines all happen in chat (they are also mirrored in the portal). On a desktop, wa.me opens WhatsApp Web; also show a QR code so the user can send the message from their phone. The "no QR trap" rule is about phones only.
3. **Make the WhatsApp step feel like the reward, not another gate.** "Your calendar is being read. Say hi to Rift on WhatsApp and your first summary will be waiting." The read runs during the handoff, so the first reply already contains something true about the user's week.

Why A wins for Rift: it is the decided direction (ON-0); it is the only order where the morning brief works on day one; and Google is now required for everyone, so A collects the hardest requirement first, while the user is still on the web and motivated. B is still the better path for people who arrive from a WhatsApp forward; it stays supported, but it ends at the same required Google step, so a B user who never taps the link never finishes setup.

### 4.4 How the pieces fit

**Invite gate.** Invite links carry a single-use code (`/join/<code>`), so most users never type it. A typed code field stays as a fallback. B checks the number against the allowlist or accepts the same invite code inside the wa.me text. Non-invited users get one waitlist reply or page; no response reveals whether anyone else is a user.

**Reverse OTP code (decided).** 8 base32 characters = 40 bits, meeting ADR-0015's ≥ 40 bits; single use; 15-minute TTL. Recommended alphabet: Crockford base32 (no I, L, O or U, so it reads aloud cleanly), shown in two groups: `Hi Rift! My code is K7QM-4F2X`. Rate-limit inbound code attempts per number. If the user edits or deletes the code, Rift does not guess. It replies with a fresh link to the page they came from (or to `/start` for B). If they return to the page after the code has expired, the page makes a new one.

**Partial Google consent.** Read the granted scopes from the token response; enable only matching features; re-ask only when the user asks for something that needs the missing scope ([Google granular consent](https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions)).

| Granted | First read | What the user sees | Re-ask trigger |
|---|---|---|---|
| Sign-in + Calendar + Gmail | Calendar, then Gmail metadata, then a few bodies (FR-2) | Full first run | None |
| Sign-in + Calendar only | Calendar only | "Gmail not connected — connect when you want school mail in your brief" | User asks about mail; morning brief offers one link once |
| Sign-in + Gmail only | Gmail only | "Calendar not connected — I can't see your week yet" | User asks about events or reminders |
| Sign-in only | None | Short questions instead (FR-7). Google counts as linked: the required sign-in is done | Any calendar or mail task |
| Flag `signup_gmail` off (after the cap or before verification) | Calendar only; Gmail never requested | Offer forwarding to the Rift address as the no-scope option (ADR-0009 §8) | After verification, one optional "add mail" link |

**AI plan connection.** In chat after the first useful result (ON-5a), not on the web sign-up path. One link opens a portal page: pick Claude or ChatGPT; a plain tip on turning off model training; then the provider's own page. Until connected, Rift runs on its onboarding model; the first read in A therefore runs on Rift's model and cost (see §7).

- **Claude — compliance gate.** Anthropic forbids third parties to "collect, store, or intermediate Claude.ai credentials or session tokens"; sign-in "must complete through Anthropic's own flow". The permitted case is the user signing in to the **unmodified Claude Code binary** hosted on the platform (Rift's agent box, ADR-0016), under Anthropic's Commercial Terms (row 15 in §3). A Rift portal field that receives the pasted code and forwards it into the box may count as intermediating. Do not build the paste field until the design is confirmed with Anthropic (§7 item 3). Never accept the code in WhatsApp (ADR-0015 §7).
- **ChatGPT / Codex.** Device-code login works only after the user turns on device-code login in ChatGPT security settings, so S6 must show that step first. The Rift page shows the code with a Copy button; the user approves on OpenAI's page; the page updates by itself. OpenAI also offers "Sign in with ChatGPT" as the route for apps that use a user's plan; check eligibility before relying on device code in production (§7 item 3).

**"Bring your logins"** (ON-8b, P1) is a portal card on the first portal visit and in Settings, never a step in the sign-up path.

### 4.5 What happens if the user stops midway

Every step saves state (ON-8). Resume is "pick up where you left off", never "start again".

| Stopped after | State kept | How Rift reaches them | Resume |
|---|---|---|---|
| Invite page | Nothing | None | Invite link still works until it expires |
| Priming, before Google | Invite reserved | None (no channel yet) | Invite link opens the priming screen |
| Google consent cancelled | Invite reserved, no tokens | None | Back on priming screen with "try again" and "start on WhatsApp instead" |
| Google granted, WhatsApp never sent | Account, grants, first read results (kept for a set period, then deleted if never linked) | **Email only**, from Rift's own domain, with a signed resume link. Rift must never message the number first. No web chat, so Rift does no work for them until they message | Resume link opens "Say hi on WhatsApp" with a fresh code |
| wa.me opened, message not sent | Code expires after 15 minutes | Same as above | Page makes a new code on return |
| B: chatted, Google not linked | Number, chat history, reminders already set. Setup marked incomplete: no AI-plan connect, no routines, no portal access | A reminder in the existing chat when a task needs Google, at most once per task; no timed nagging | Signed link in chat (10–15 min TTL; "send me a new link" gives another) |
| AI plan not connected | Everything else | Rift keeps working on its onboarding model; mentions the plan once when a task needs more | "Connect my plan" in chat or portal |
| Routines not confirmed | Proposals saved, nothing running | Proposals stay in the portal "Start here" list | One tap in chat or portal |

---

## 5. v1 screen list

Designed at 360 px width first (ADR-0011). "Chat" means the message is also mirrored in the portal. Every screen has a loading state (skeleton, not spinner-only) unless noted; every error keeps the user's input.

| # | Screen | Purpose | Key content | Primary action | States (incl. error and empty) |
|---|---|---|---|---|---|
| S1 | Landing / invite | Say what Rift is and let invited people in | One-line promise for families; a real-looking WhatsApp chat; "Invite only for now"; invite code field (prefilled from `/join/<code>`) | **Continue with Google** (A); secondary text link **Start on WhatsApp instead** (B; Google still needed later) | Valid invite → S2. Invalid or used code → "This invite doesn't work. Ask the person who invited you for a new one" + waitlist. Expired → same with waitlist. No code → waitlist form (email only) |
| S2 | Sign-up priming | Explain Google before Google asks (Google requires an in-app explanation) | Three plain lines: "Rift reads your calendar to plan your day", "Rift reads email to spot school notices and bills — it never sends without asking", "You can tick only what you're happy with". A note: "Google will say Rift isn't verified yet. That's expected during the beta." Link to privacy policy | **Continue with Google** | Back from Google with cancel → "No problem. Try again, or start on WhatsApp." Google error → retry. Signed-in Google account not on invite → waitlist, token revoked, nothing stored |
| S3 | Google result | Confirm what was granted and start the read | Ticks per area: Calendar ✓, Gmail ✓ or "Not connected — you can add it later"; "Reading your last 90 days… you don't need to wait" | **Next: say hi on WhatsApp** | All granted. Partial (see §4.4 matrix). Sign-in only → "I'll ask a few questions instead". Read failed → continues; result says so in chat |
| S4 | WhatsApp verify (reverse OTP) | Prove the number and link it | "Say hi to Rift on WhatsApp. We'll fill in the message — just press send." Big button. Desktop: QR + "or open WhatsApp Web". Small print: "Rift will only message you after you message it." | **Open WhatsApp** | Waiting (page listens; "Didn't open? Copy the message" fallback). Success → "You're connected. Carry on in WhatsApp" (S7 on desktop). Code expired → new code automatically. Number already linked to another account → generic "This number can't be linked. Contact support" (no enumeration). Not allowlisted (B) → one waitlist reply |
| S5 | Google connect (B — required — and extra accounts) | One-tap sign-in and consent from a chat link | Same three lines as S2, plus "This finishes your setup and lets you sign in to Rift on the web"; account label picker (personal / work / other) after return | **Continue with Google** | Link expired or used → "This link has expired. Ask Rift for a new one." Partial grant → same matrix. Same Google account already linked → "Already connected" |
| S6 | Connect AI plan | Let the user run Rift on their own Claude or ChatGPT plan | Two cards (Claude, ChatGPT); what it is in one sentence; tip with steps to turn off training; "You can skip — Rift still works" | **Connect Claude** / **Connect ChatGPT** | Claude: provider's own sign-in; the code-return step is pending Anthropic's confirmation (§4.4). ChatGPT/Codex: first "Turn on device-code sign-in in ChatGPT settings" with steps; then a short code with Copy and "waiting for you to approve…", updates by itself. Wrong or expired code → "That code didn't work. Get a new one." Plan signed out later → one reconnect link |
| S7 | First-run read progress | Show the work and the result without making the user wait | "Reading your calendar and email" with a count (events, emails, period — FR-4); then "Is this right?" facts with sources, uncertain facts off (FR-3); then three tasks and two routines with a one-line reason each (FR-5) | **Looks right** / one-tap **Start** per proposal | Running (can leave; result also goes to chat). Little data → "I found only a few things" + up to four questions (FR-7). Google not connected → questions only. Read failed → "I couldn't read your calendar. Try again" + continue. "Everything is wrong" → clear all proposed facts, ask questions |
| S8 | Done / home | The portal's resting state | Greeting; "What Rift is doing" (active routines, next run); "Start here" proposals; link to open the WhatsApp chat; connection health strip | **Open WhatsApp** | Empty: "Nothing running yet — try 'remind me…' in WhatsApp" with three example prompts. Connection broken → amber banner with **Reconnect** |
| S9 | Settings · Connections | Manage Google accounts, WhatsApp number, AI plan | Each connection: label, what it can read/do, last sync time, status | **Add account** / **Reconnect** / **Remove** | Healthy, stale (last sync > 24 h), revoked, error. Empty → "No accounts yet" + connect button. Remove asks to confirm and says what stops working |
| S10 | Settings · Permissions and grants | Show what Rift may do without asking | Per area (calendar, reminders, email, messages): Ask every time / Allowed for this; list of standing grants with "Revoke"; Google scopes granted per account | **Revoke** | Empty: "No standing permissions yet — Rift will offer them as you approve things." Hard lines (new email recipients, payments, account changes) show "Always asks" and cannot be changed (ADR-0010 §1, §4) |
| S11 | Settings · Memory | See and correct what Rift knows | Facts grouped (people, places, routines, preferences) with source and date; edit; delete; "Forget this" | **Edit** / **Delete** | Empty: "Rift hasn't learned anything yet." Proposed facts awaiting confirmation shown first. Delete confirms |
| S12 | Settings · Routines | Turn routines on/off and edit time, content, destination | Each routine: when, what it uses, what it does, where it goes, quiet-hours behaviour | **Turn on** / **Edit** | Empty: suggestions from the first read. Paused (connection broken) shows why |
| S13 | Settings · Sign-in | Show how the user gets back in without WhatsApp (ON-8a) | Google sign-in account (required); WhatsApp number; active sessions with sign-out | **Sign out other sessions** | Google sign-in revoked at Google → "Sign in with Google again to keep access" (portal reached by a WhatsApp magic link). Data scopes revoked but sign-in kept → shown under Connections, not here |
| S14 | Bring your logins (P1) | Optional vault import | What file to export from the password manager; what Rift stores and how; skip | **Upload file** / **Skip** | Wrong format, partial import with a list of skipped rows, success count. Never in the sign-up path |
| S15 | Data export and delete | Give users control (ADR-0015 §8) | Export: what's included, delivered by link to the portal. Delete: what is removed, what Google tokens are revoked, timing | **Export my data** / **Delete my account** | Export preparing / ready / expired link. Delete requires typing "delete" (or confirming in chat); grace period shown; cannot be undone after it |
| S16 | Legal | Terms, privacy, Google Limited Use disclosure | Plain-language summary at the top, full text below; date and version | none | Static, cached; linked from S1, S2, S6 and the footer |

Portal sign-in (no separate screen): "Continue with Google" or a WhatsApp magic link (ask Rift "open my portal"), per ADR-0011. Not available to a B user before Google is linked.

Chat surfaces (no screen, but must be designed): welcome after S4 (with a vCard so Rift is saved by name); first-run result card; short questions with WhatsApp buttons and numbered-reply fallback; AI-plan link message; routine proposals; "not invited" reply; "send me a new link" reply.

---

## 6. Brand tokens and design direction

### 6.1 Tokens from the Rift website repo

Taken from `rift/app/globals.css`, `app/layout.tsx`, `app/components/ui/*` and `public/*`. Contrast measured with the WCAG formula.

| Token | Value | Use on the site | Contrast and notes |
|---|---|---|---|
| `ink` / foreground | `#25252d` | Body and heading text, dark logo | 15.2:1 on white |
| `background` | `#ffffff` | Page | — |
| `brand` | `#1279bb` | Primary button, user ("out") chat bubble, focus ring, step numbers | 4.69:1 with white text — passes AA for normal text, narrowly. Do not lighten |
| `brand-hover` | `#0f6399` | Primary hover | 6.43:1 |
| `brand-green` | `#199362` | Toggles "on", step 03 accent | 3.9:1 on white — **non-text and large text only** |
| `sky` | `#82ceff` | Light-blue image/feature cards, sky logo mark | Background only; ink on sky 8.85:1 |
| `panel` | `#292931` | Dark section background | White on panel 14.4:1 |
| `panel-2` | `#303038` | Solid dark tiles | — |
| `surface` | `#fafafa` | Cards | — |
| `mist` | `#e9e9eb` | Rift ("in") chat bubble, muted hover | Ink on mist 12.5:1 |
| `muted` | `#6e7078` | Secondary text | 4.94:1 on white, 4.73:1 on surface |
| Font, sans | Geist (`next/font/google`) | Everything | Free (OFL) |
| Font, mono | Geist Mono | Code, labels | — |
| Font, footer links | IBM Plex Sans 400 | Footer only | Consider dropping for one family |
| Type scale | Body 15–16 px (`text-[15px]`/`text-base`), lead 18–20 px; h2 fluid 24→48 px (`clamp(1.5rem,0.94rem+2.29vw,3rem)`); h1 fluid 24→52 px; weight 500 for headings; tracking −0.02 to −0.04 em; line height 1.1–1.15 | — | Keep body at 16 px minimum in the portal (older eyes, iOS zoom on inputs) |
| Radii | `rounded-lg` (8 px) buttons and pills; `rounded-2xl` (16 px) cards; 20 px chat bubbles with a 6 px "tail" corner; `rounded-full` switches and avatars | — | — |
| Button heights | 40 px (light), 44 px mobile / 52 px desktop (primary) | — | Meets WCAG 2.2 target size (24 px) and Apple 44 pt |
| Motion | `ease-out-strong` `cubic-bezier(0.23,1,0.32,1)`; 150 ms; press scale 0.97; `motion-reduce` respected | — | Keep; reduce on progress screens |
| Texture | Blue dithered halftone photos (Singapore skyline `hero-dither.webp`, `footer-skyline-dither.webp`, `chat-dither.webp`), dotted grid `cta-pattern.webp` | Hero, CTA, footer | A distinctive asset; reuse as quiet backgrounds on S1, S4 and the done screen |
| Logo and mark | Wordmark "rift" in ink or white; pixel-grid mark in ink, white and sky | Header, favicon | — |

**Voice on the current site is not usable for onboarding.** The site still uses the older SME positioning ("Rift handles your business from the chat…"), the FAQ is placeholder text, and the phone CTA is a placeholder. Take the tokens, not the copy.

### 6.2 Design direction: like the competitors, but better

What to keep from the market: one promise and one button (Poke, Instinct); the chat as the hero image (Poke, Luzia); the user sends the first message (Folk, Pally, Tomo); "here is what I learned, with reasons" (Town, Fo); visible steps and a result card (Fo).

Where Rift should be better, for a 30–50-year-old parent on a phone:

1. **Calm, not clever.** Plain sentences, sentence case, no jargon ("OAuth", "scopes", "CLI" never appear). Warm but short. A dry line is fine; roasting the user is not.
2. **One job per screen.** One heading, at most three short lines, one primary button in the thumb zone, a quiet secondary link. No more than four web screens before WhatsApp in path A (S1, S2, Google, S3/S4).
3. **Show the WhatsApp chat, in Rift colours.** User bubbles in `brand`, Rift bubbles in `mist`, like the site. The handoff screen (S4) shows the exact message the user will send.
4. **Honest progress.** Counts and periods ("Read 214 events and 1,032 emails from the last 90 days"), sources on every fact, uncertain facts off. Town's empty-state honesty, Fo's speed.
5. **Trust in the layout, not in a badge.** Every permission screen says what Rift reads, what it never does without asking, and how to undo it. The "never sends without asking" promise sits next to every connect button.
6. **Texture as identity.** Blue dither and dotted grid as a quiet background behind the S1 promise and the "You're connected" moment. Keep forms on plain white for legibility.
7. **Accessible by default.** 16 px body minimum, 44 px targets, visible focus ring (`brand/60`), no colour-only status (icon + word), `prefers-reduced-motion`, works at 200% zoom and with large system fonts.

---

## 7. Conflicts and open questions for the ADRs

Decisions made on 2026-10-11 (no passkeys, no web chat, Google required, 8-character code) conflict with text in the ADRs and PRD. This page does not edit them; the owners should update them in one PR.

1. **Passkeys and web chat are still in the ADRs.** ADR-0011 (Auth: passkeys; "Web chat" bullet), ADR-0015 §2a ("Rift works through web chat until they do") and §6 ("passkey or Google sign-in"), and PRD ON-8a ("a passkey on their phone or Google sign-in… reach Rift's web chat") need updating to "Google sign-in required; no passkeys or web chat in v1".
2. **No fallback channel if the shared number is banned.** ADR-0002 and PRD §9 rely on a web-chat fallback. Without it, a ban leaves users with the portal (Google sign-in) and email only until a new number is live. Number migration still needs the user to message the new number first. Decide what the portal shows in that case and how fast a new number can be offered.
3. **AI-plan connection needs a compliance check before build.** Anthropic forbids third-party apps from offering Claude.ai login or intermediating Claude credentials. The exception is a user signing in to the unmodified Claude Code binary that a platform hosts, under the Commercial Terms (§3 row 15). Confirm with Anthropic that a portal page relaying the sign-in code into the hosted binary is allowed. If it is not, the user must complete sign-in inside the binary's own flow (for example a terminal view in the portal) or use an API key. For OpenAI, confirm whether device-code login in a hosted Codex is acceptable or whether "Sign in with ChatGPT" (gated for commercial apps) is required. Affects ADR-0016 and ON-5a.
4. **Who pays for the first read in path A.** The read starts at sign-up, before any AI plan is connected, so it runs on Rift's onboarding model and budget. Needs a cost test and a cap (for example, metadata only plus at most N bodies).
5. **Unverified-app cap accounting.** Google's pages say the cap is lifetime and cannot be reset, but not whether revoked or denied grants free a slot. Gate Google behind the invite check and treat every grant as a used slot.
6. **Requiring Google means the Gmail warning hits everyone in wave 1.** Google sign-in alone is non-sensitive. If the warning or the cap becomes a problem, ask for sign-in + Calendar at sign-up and Gmail read only in context — still within the "Google required" decision.
7. **Email is the only way to re-engage path-A users who never message on WhatsApp.** Needs a sending domain and a short, opt-out-able sequence (one reminder after 24 h, one after 72 h, then stop), plus a retention limit for their Google data if they never link WhatsApp.
8. **Incomplete B users.** Decide what an incomplete B user may do before Google is linked (recommended: reminders and simple answers only; no routines, no AI plan, no portal) and when their data is deleted if they never link Google.
9. **Allowlist key for B.** Invite codes should work in both orders; an invite code inside the wa.me text is enough to admit a B user.
10. **Mascot and name step (ON-9, P2).** Keep out of the v1 sign-up path; offer later in chat or Settings.

## Sources

Opened on 2026-10-11 unless tagged [N].

- Team Notion: Agent Flow Maps, Agent Onboarding Flows, Onboarding flow, First run, Product direction [N]; "Agent Flow Maps (Copy)" PDF [N]
- Rift website repo: `app/globals.css`, `app/layout.tsx`, `app/components/ui/*`, `public/*`
- Poke [V]: [poke.com](https://poke.com) · [release notes](https://poke.com/docs/release-notes) · [pricing](https://poke.com/pricing) · [docs](https://poke.com/docs)
- Poke [S]: [TechCrunch 2026-04-08](https://techcrunch.com/2026/04/08/poke-makes-ai-agents-as-easy-as-sending-a-text/) · [TechCrunch 2026-07-24](https://techcrunch.com/2026/07/24/why-cognition-bought-poke-ai-personality-is-becoming-a-competitive-advantage/) · [Srivatsa, Substack 2025-09-23](https://tanishasrivatsa.substack.com/p/i-spent-30-minutes-arguing-with-a) · [Shlok, 2025-09-22](https://www.shloked.com/writing/openpoke) · [Composio, OpenPoke](https://composio.dev/content/open-poke) · X posts on price haggling ([1](https://x.com/alexkaplan0/status/1965158155002020019), [2](https://x.com/mgonto/status/1967352220976054718); not opened, via search)
- Lindy [V]: [iMessage and SMS docs](https://docs.lindy.ai/features/imessage-sms)
- WhatsApp [V]: [Click to chat](https://faq.whatsapp.com/5913398998672934) · [Link to WhatsApp from a different app](https://faq.whatsapp.com/425247423114725)
- Google [V]: [OAuth 2.0 policies](https://developers.google.com/identity/protocols/oauth2/policies) · [Granular permissions](https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions) · [Web server flow, incremental auth](https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth) · [Unverified apps](https://support.google.com/cloud/answer/7454865) · [User cap](https://support.google.com/cloud/answer/15549945)
- NN/g [V]: [Mobile-app onboarding (2020)](https://www.nngroup.com/articles/mobile-app-onboarding/) · [Permission requests (2019)](https://www.nngroup.com/articles/permission-requests/)
- Baymard [V]: [Delayed account creation (2023)](https://baymard.com/blog/delayed-account-creation) · [Touch keyboard types](https://baymard.com/labs/touch-keyboard-types) · [Avoid inline labels](https://baymard.com/research-articles/mobile-forms-avoid-inline-labels)
- W3C [V]: [What's new in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/) · [2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) · [3.3.8](https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum.html) · [1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
- AI providers [V]: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Claude Code authentication](https://code.claude.com/docs/en/authentication) · [Codex authentication](https://learn.chatgpt.com/docs/auth)
- Other competitor sources: [competitors.md](competitors.md#sources)
