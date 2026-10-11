> Status: Research · 2026-10-11

# Onboarding research: Poke teardown, competitor flows, best practice and a recommended Rift v1 flow

Research input for ON-0 … ON-9, FR-1 … FR-8 ([PRD](../product/prd.md)), [ADR-0015](../adr/0015-identity-and-onboarding-linkage.md), [ADR-0011](../adr/0011-portal-web-app.md) and [ADR-0009](../adr/0009-google-integration.md). ADRs decide; this page recommends.

Source tags follow [competitors.md](competitors.md): **[V]** verified on a primary page on 2026-10-11, **[N]** team Notion capture (Agent Flow Maps, Agent Onboarding Flows, 9–10 Oct 2026), **[S]** secondary (press, review, social post), **[U]** unverified. No personal data appears here. The PNG/PDF attachments shared with the team were reviewed; only the "Agent Flow Maps (Copy)" PDF is about onboarding (same content as the Notion page). The other images and PDFs show unrelated projects and were not used.

Constraints taken as decided (from the brief and the ADRs):

- WhatsApp only in v1, one shared Rift number (Baileys). Rift never messages a number that has not messaged Rift first. Phone proof is a **reverse OTP**: the user sends a prefilled code from WhatsApp.
- "Continue with Google" at sign-up asks for Calendar + Gmail read up front (Town-style). Granular consent means partial grants. Gmail is restricted: the unverified-app warning shows and a 100-user lifetime cap applies until verification.
- No passkeys in v1. Both WhatsApp and Google are wanted.
- Users connect their own Claude or ChatGPT/Codex plan through the provider's sign-in page.
- Optional "bring your logins" (password CSV import) in the portal.
- Invite-only closed beta.

---

## 1. Poke onboarding teardown

Built from the team's own Poke sign-up on 9 Oct 2026 [N], Poke docs and press [V/S]. Web research for walkthrough videos and social posts was still running when this page was written; items marked [U] need checking.

| # | Step | What happens | Tone and notes |
|---|---|---|---|
| 1 | Home page | One promise, one button "Get Started"; the picture is a real text chat [N] | Confident, short. Shows the chat, not a feature list |
| 2 | First name | Asks only the first name [N] | Easy first win |
| 3 | What should Poke handle? | Tap chips: Email, Calendar, Reminders, Daily Brief and 11 more; progress dots [N] | The "what can I take off your plate" question, as chips |
| 4 | Phone number | User types a number; no skip; human check [N] | Number comes after two easy steps |
| 5 | Code | Poke sends an SMS code; user types it [N] | Classic forward OTP: Rift cannot copy this (it would message first) |
| 6 | Connect email | Gmail or Outlook; "Set up later" skip; pop-up window [N] | Optional, before the chat |
| 7 | Google consent | Own Google app; one request for Gmail (read, change), Calendar and Contacts [N] | Wide ask in one go |
| 8 | Paid plan offer | Pro US$19/mo and Ultra US$199/mo, Ultra preselected, "Not now" skip, Stripe [N] | Money before the first message: the part to avoid |
| 9 | Handoff | iPhone: QR to open Apple Messages; others: text a US number. The user sends the first message [N] | Same "user messages first" rule as Rift; no WhatsApp |
| 10 | First message | Reviews say Poke adds a contact card, greets, asks why the user wants it, and uses what it read from email to make the first reply personal [S layer3labs] | Personality is the product: witty, a little cheeky (TechCrunch on Cognition buying Poke: "AI personality is becoming a competitive advantage") [S] |
| — | Channels | Apple Messages, Telegram, RCS; WhatsApp "temporarily unavailable (except in Italy and Brazil)" since 2026-02-02 [V Poke docs] | — |

**Borrow:** one promise and one button; tap chips instead of typing; the first message written for the user; a first reply that already knows something true about them; a confident, human voice.
**Do not borrow:** a typed number plus SMS code (breaks Rift's rule); nine web steps before value; a price screen before the first chat; a wide first Google ask (Contacts not needed for day one); cheekiness aimed at the user (the ICP is 30–50-year-old parents).

---

## 2. Competitor onboarding comparison

From the Agent Flow Maps captures (9–10 Oct 2026) [N] and [competitors.md](competitors.md). "AI-plan connect" = the user brings their own Claude/ChatGPT plan; no competitor observed does this.

| Product | Steps to first value | Phone verification | Google consent timing | AI-plan connect |
|---|---|---|---|---|
| Poke | 9 web steps, then first text | Typed number + SMS code | In web setup, before chat; Gmail, Calendar, Contacts | No |
| Town | Google sign-up, 8-step wizard; 3 routines on by default; profile from mail (>2.5 min) | Typed number + 6-digit code sent on WhatsApp | First tap (sign-up); Gmail, Calendar, Drive | No |
| Folk | 3 taps on a web chat, prefilled WhatsApp text; 2 reminders after 3 messages | Reverse: user sends prefilled text with code | Only when asked; one link in chat; wide (Drive, Tasks, Contacts) | No |
| Tomo | Pick one of two first messages, send it | Reverse: text with hidden code | Not captured | No |
| Pally | One button opens messages with "Hey Pally!" + code | Reverse: text with code | Not captured | No |
| Fo (Wajo) | Sign-up, Gmail+Calendar on screen 2; six tasks 15 s later | Reverse: user texts a 6-digit code from a QR | Screen 2; Gmail, Calendar, Drive, Meet | No |
| Lindy | Sign-up, Slack, phone, email; first task starts itself | Reverse: scan QR, send one text | Step 3, skippable; Gmail and Calendar | No |
| Instinct | Phone sign-in, link WhatsApp; 4 reminders after 3 messages, nothing connected | Typed number + SMS code | Only when a task needs it | No |
| Luzia | One wa.me link with "hola"; 1 reminder after 3 messages | None (WhatsApp sender is the identity) | Only when asked; Gmail + Calendar only | No |
| Martin | Sign-up, 3 survey taps, paywall with no skip | After payment (not reached) | After payment | No |
| Zapia | Own app; chat visible before sign-in | App sign-in | Not captured (CASA Tier 2 passed) | No |

---

## 3. Best-practice checklist

| # | Practice | Rift application | Source |
|---|---|---|---|
| 1 | Let the user send the first message with a prefilled code (click-to-chat) | S4 reverse OTP; 40-bit single-use code | [WhatsApp click-to-chat](https://faq.whatsapp.com/5913398998672934); Agent Flow Maps [N] |
| 2 | Explain each permission in the app before Google asks | S2 priming screen | [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies) |
| 3 | Request scopes in context, incrementally (`include_granted_scopes`) | B and extra scopes (gmail.send) later | [Google OAuth web server flow](https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth) |
| 4 | Handle granular consent: read granted scopes, degrade gracefully, re-ask only in context | §4.4 matrix | [Granular permissions](https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions) |
| 5 | Plan for the unverified-app screen and 100-user lifetime cap | Invite gate before Google; priming copy | [User cap](https://support.google.com/cloud/answer/15549945); [Restricted scopes](https://support.google.com/cloud/answer/13464325) |
| 6 | Value before access; shortest path to a first useful result | ON-5 quick win; read runs in background | Agent Flow Maps [N]; [NN/g mobile onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/) |
| 7 | Prime permissions just before they are needed, with a clear benefit | S2, S5, S6 | [NN/g permission requests](https://www.nngroup.com/articles/permission-requests/) |
| 8 | Few fields, social sign-in, no forced account before value | One Google button; no password | [Baymard account creation](https://baymard.com/blog/delays-account-creation) |
| 9 | Accessible authentication: no memorising or transcribing codes | Prefilled code; paste buttons for AI-plan codes | [WCAG 2.2 SC 3.3.8](https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum) |
| 10 | Redundant entry: never ask twice | Don't re-ask facts from Google (FR-8) | [WCAG 2.2 SC 3.3.7](https://www.w3.org/WAI/WCAG22/Understanding/redundant-entry) |
| 11 | Target size at least 24 px; focus not obscured | 44 px buttons; sticky CTAs don't hide focus | [SC 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum), [SC 2.4.11](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum) |
| 12 | Save progress; resume where left off | §4.5 | PRD ON-8 |
| 13 | Short-lived single-use tokens for links and codes | ADR-0015 §2, §4 | [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) |

URLs in rows 1, 6–8 were not re-opened for this page [U]; confirm before citing in an ADR.

---

## 4. Recommended Rift v1 onboarding flow

### 4.1 The two orders

**(A) Google first on the web, then WhatsApp reverse OTP.** Invite check → priming → "Continue with Google" (sign-in + Calendar + Gmail read in one consent) → the first read starts in the background → "Say hi to Rift on WhatsApp" (wa.me with a code) → everything after that happens in chat.

**(B) WhatsApp first, then a Google link in chat.** "Say hello" on the website (or a direct message to the number) → the inbound message proves the number and checks the allowlist → a useful result with nothing connected (ON-5) → one signed link in chat opens Google consent (ON-6) → the first read → results in chat.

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
  read --> waA["Say hi on WhatsApp: wa.me with prefilled code"]
  waA -->|"Message with valid code arrives"| bindA["Number proved and bound to the Google account"]
  waA -->|"Never sent"| webchat["Web chat works. Resume email from Rift domain. No WhatsApp message ever sent"]
  bindA --> chat["Chat: welcome, results of first read, short questions only for gaps"]

  pick -->|"B. Say hello on WhatsApp"| waB["wa.me with prefilled code, or user messages the number"]
  waB -->|"Inbound message"| allow{"Allowlisted number or valid code?"}
  allow -->|"No"| once["One polite reply with waitlist link"]
  allow -->|"Yes"| quick["Quick win with nothing connected: 2 to 4 reminders from 3 messages"]
  quick --> linkG["One signed link in chat opens Google consent"]
  linkG -->|"Granted, maybe partial"| readB["First read starts"]
  linkG -->|"Declined"| noG["Keeps working on chat only. Asks again only when a task needs Google"]
  readB --> chat

  chat --> plan["Connect your AI plan: link to portal page, provider sign-in"]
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
| Recovery identity without passkeys (ON-8a) | Satisfied by the Google sign-in itself | Not satisfied until the user connects Google, or until a recovery-email sign-in is allowed (see §7) |
| First-screen fear for a 45-year-old | Higher. Google's "unverified app" warning and a mail permission arrive before any value | Lower. The user is chatting within one tap and gets a result before any permission |
| Time to first value | About 4 taps to a running read; the first chat message lands with real calendar facts | About 2 taps to a first reply; a reminder after 3 messages; calendar facts only after the Google link |
| Phone handoff | The browser tab is left behind when wa.me opens the WhatsApp app. Everything after must run in chat | Natural. The user is already in WhatsApp; the Google link opens a browser and returns to chat |
| Abandonment | If they stop before WhatsApp, Rift can only email them (it must never message the number first) | If they stop before Google, Rift may send one gentle nudge in the existing chat |
| Proven pattern | Town, Fo (mail first; profile or tasks from mail) [N] | Folk, Luzia, Instinct, Pally, Tomo (message first; Google when a task needs it) [N] |

### 4.3 Recommendation

**Use A as the default website entry and keep B as a supported entry, with three changes to A.**

1. **Put the invite check and a priming screen before Google.** The unverified-app cap counts every user who grants a restricted scope ([Google user cap](https://support.google.com/cloud/answer/15549945)); a non-invited grant would waste a slot and show a scary screen for nothing. Ask for the invite code or invited email first, pass the email as `login_hint`, then open Google. Keep the server check after the callback (revoke the token, store nothing) as a backstop. Whether a revoked grant still counts towards the cap is not documented; treat every grant as a used slot until Google confirms otherwise.
2. **End the web flow at "Say hi on WhatsApp".** On a phone, wa.me opens the WhatsApp app and the browser tab is effectively gone. The first-run results, the short questions, the AI-plan link and the routines all happen in chat (they are also mirrored in the portal). On a desktop, wa.me opens WhatsApp Web; also show a QR code so the user can send the message from their phone. The "no QR trap" rule is about phones only.
3. **Make the WhatsApp step feel like the reward, not another gate.** "Your calendar is being read. Say hi to Rift on WhatsApp and your first summary will be waiting." The read runs during the handoff, so the first reply already contains something true about the user's week.

Why A wins for Rift: it is the decided direction (ON-0); it is the only order where the morning brief works on day one; and without passkeys, Google is the only non-WhatsApp sign-in, so A gets the recovery identity for free while B leaves many users without one. B is still the better path for people who arrive from a WhatsApp forward or refuse Google; it stays fully supported and converges on the same chat.

### 4.4 How the pieces fit

**Invite gate.** Invite links carry a single-use code (`/join/<code>`), so most users never type it. A typed code field stays as a fallback. B checks the number against the allowlist or accepts the same invite code inside the wa.me text. Non-invited users get one waitlist reply or page; no response reveals whether anyone else is a user.

**Reverse OTP code.** ADR-0015 requires at least 40 bits, single use, 15-minute TTL. The brief's example ("Hi Rift 4F7K2") is 5 characters, about 25 bits, which is too short. Use 8 Crockford base32 characters (40 bits; no I, L, O or U to avoid misreading), shown in two groups: `Hi Rift! My code is K7QM-4F2X`. If the user edits or deletes the code, Rift does not guess. It replies with a fresh link to the page they came from (or to `/start` for B). If they return to the page after the code has expired, the page makes a new one.

**Partial Google consent.** Read the granted scopes from the token response; enable only matching features; re-ask only when the user asks for something that needs the missing scope ([Google granular consent](https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions)).

| Granted | First read | What the user sees | Re-ask trigger |
|---|---|---|---|
| Sign-in + Calendar + Gmail | Calendar, then Gmail metadata, then a few bodies (FR-2) | Full first run | None |
| Sign-in + Calendar only | Calendar only | "Gmail not connected — connect when you want school mail in your brief" | User asks about mail; morning brief offers one link once |
| Sign-in + Gmail only | Gmail only | "Calendar not connected — I can't see your week yet" | User asks about events or reminders |
| Sign-in only | None | Short questions instead (FR-7); account and recovery are still set up | Any calendar or mail task |
| Flag `signup_gmail` off (after the cap or before verification) | Calendar only; Gmail never requested | Offer forwarding to the Rift address as the no-scope option (ADR-0009 §8) | After verification, one optional "add mail" link |

**AI plan connection.** In chat after the first useful result (ON-5a), not on the web sign-up path. One link opens a portal page: pick Claude or ChatGPT; a plain tip on turning off model training; then the provider's own page. Claude shows a code: the user pastes it into the **Rift portal field**, never into WhatsApp (ADR-0015 §7: secrets do not enter through chat). Codex uses a device code: the Rift page shows a short code, the user enters it on OpenAI's page, and the page updates by itself. Until connected, Rift runs on its onboarding model; the first read in A therefore runs on Rift's model and cost (see §7).

**"Bring your logins"** (ON-8b, P1) is a portal card on the first portal visit and in Settings, never a step in the sign-up path.

### 4.5 What happens if the user stops midway

Every step saves state (ON-8). Resume is "pick up where you left off", never "start again".

| Stopped after | State kept | How Rift reaches them | Resume |
|---|---|---|---|
| Invite page | Nothing | None | Invite link still works until it expires |
| Priming, before Google | Invite reserved | None (no channel yet) | Invite link opens the priming screen |
| Google consent cancelled | Invite reserved, no tokens | None | Back on priming screen with "try again" and "start on WhatsApp instead" |
| Google granted, WhatsApp never sent | Account, grants, first read results | **Email only**, from Rift's own domain, with a signed resume link. Rift must never message the number first. Web chat works meanwhile | Resume link opens "Say hi on WhatsApp" with a fresh code |
| wa.me opened, message not sent | Code expires after 15 minutes | Same as above | Page makes a new code on return |
| B: chatted, Google declined | Number, chat history, reminders | One nudge in the existing chat when a task needs Google; no repeat nagging | Signed link in chat (10–15 min TTL; "send me a new link" gives another) |
| AI plan not connected | Everything else | Rift keeps working on its onboarding model; mentions the plan once when a task needs more | "Connect my plan" in chat or portal |
| Routines not confirmed | Proposals saved, nothing running | Proposals stay in the portal "Start here" list | One tap in chat or portal |

---

## 5. v1 screen list

Designed at 360 px width first (ADR-0011). "Chat" means the message is also mirrored in the portal. Every screen has a loading state (skeleton, not spinner-only) unless noted; every error keeps the user's input.

| # | Screen | Purpose | Key content | Primary action | States (incl. error and empty) |
|---|---|---|---|---|---|
| S1 | Landing / invite | Say what Rift is and let invited people in | One-line promise for families; a real-looking WhatsApp chat; "Invite only for now"; invite code field (prefilled from `/join/<code>`) | **Continue with Google** (A); secondary text link **Start on WhatsApp instead** (B) | Valid invite → S2. Invalid or used code → "This invite doesn't work. Ask the person who invited you for a new one" + waitlist. Expired → same with waitlist. No code → waitlist form (email only) |
| S2 | Sign-up priming | Explain Google before Google asks (Google requires an in-app explanation) | Three plain lines: "Rift reads your calendar to plan your day", "Rift reads email to spot school notices and bills — it never sends without asking", "You can tick only what you're happy with". A note: "Google will say Rift isn't verified yet. That's expected during the beta." Link to privacy policy | **Continue with Google** | Back from Google with cancel → "No problem. Try again, or start on WhatsApp." Google error → retry. Signed-in Google account not on invite → waitlist, token revoked, nothing stored |
| S3 | Google result | Confirm what was granted and start the read | Ticks per area: Calendar ✓, Gmail ✓ or "Not connected — you can add it later"; "Reading your last 90 days… you don't need to wait" | **Next: say hi on WhatsApp** | All granted. Partial (see §4.4 matrix). Sign-in only → "I'll ask a few questions instead". Read failed → continues; result says so in chat |
| S4 | WhatsApp verify (reverse OTP) | Prove the number and link it | "Say hi to Rift on WhatsApp. We'll fill in the message — just press send." Big button. Desktop: QR + "or open WhatsApp Web". Small print: "Rift will only message you after you message it." | **Open WhatsApp** | Waiting (page listens; "Didn't open? Copy the message" fallback). Success → "You're connected. Carry on in WhatsApp" (S7 on desktop). Code expired → new code automatically. Number already linked to another account → generic "This number can't be linked. Contact support" (no enumeration). Not allowlisted (B) → one waitlist reply |
| S5 | Google connect (B and extra accounts) | One-tap consent from a chat link | Same three lines as S2, account label picker (personal / work / other) after return | **Continue with Google** | Link expired or used → "This link has expired. Ask Rift for a new one." Partial grant → same matrix. Same Google account already linked → "Already connected" |
| S6 | Connect AI plan | Let the user run Rift on their own Claude or ChatGPT plan | Two cards (Claude, ChatGPT); what it is in one sentence; tip with steps to turn off training; "You can skip — Rift still works" | **Connect Claude** / **Connect ChatGPT** | Claude: provider page opens, then a paste field for the code (masked, paste button). ChatGPT/Codex: shows a short code and "waiting for you to approve…", updates by itself. Wrong or expired code → "That code didn't work. Get a new one." Plan signed out later → one reconnect link |
| S7 | First-run read progress | Show the work and the result without making the user wait | "Reading your calendar and email" with a count (events, emails, period — FR-4); then "Is this right?" facts with sources, uncertain facts off (FR-3); then three tasks and two routines with a one-line reason each (FR-5) | **Looks right** / one-tap **Start** per proposal | Running (can leave; result also goes to chat). Little data → "I found only a few things" + up to four questions (FR-7). Google not connected → questions only. Read failed → "I couldn't read your calendar. Try again" + continue. "Everything is wrong" → clear all proposed facts, ask questions |
| S8 | Done / home | The portal's resting state | Greeting; "What Rift is doing" (active routines, next run); "Start here" proposals; quick links to chat on WhatsApp and web chat; connection health strip | **Open WhatsApp** | Empty: "Nothing running yet — try 'remind me…' in WhatsApp" with three example prompts. Connection broken → amber banner with **Reconnect** |
| S9 | Settings · Connections | Manage Google accounts, WhatsApp number, AI plan | Each connection: label, what it can read/do, last sync time, status | **Add account** / **Reconnect** / **Remove** | Healthy, stale (last sync > 24 h), revoked, error. Empty → "No accounts yet" + connect button. Remove asks to confirm and says what stops working |
| S10 | Settings · Permissions and grants | Show what Rift may do without asking | Per area (calendar, reminders, email, messages): Ask every time / Allowed for this; list of standing grants with "Revoke"; Google scopes granted per account | **Revoke** | Empty: "Rift asks before every action" (default). Outward actions show "Always asks" and cannot be changed (ADR-0010) |
| S11 | Settings · Memory | See and correct what Rift knows | Facts grouped (people, places, routines, preferences) with source and date; edit; delete; "Forget this" | **Edit** / **Delete** | Empty: "Rift hasn't learned anything yet." Proposed facts awaiting confirmation shown first. Delete confirms |
| S12 | Settings · Routines | Turn routines on/off and edit time, content, destination | Each routine: when, what it uses, what it does, where it goes, quiet-hours behaviour | **Turn on** / **Edit** | Empty: suggestions from the first read. Paused (connection broken) shows why |
| S13 | Settings · Sign-in and recovery | Keep a way in without WhatsApp (ON-8a) | Google sign-in status; optional recovery email (verified by link); active sessions with sign-out | **Add recovery email** | Missing Google sign-in (B users) → warning card "so you never lose Rift if WhatsApp has a problem". Email not verified → resend |
| S14 | Bring your logins (P1) | Optional vault import | What file to export from the password manager; what Rift stores and how; skip | **Upload file** / **Skip** | Wrong format, partial import with a list of skipped rows, success count. Never in the sign-up path |
| S15 | Data export and delete | Give users control (ADR-0015 §8) | Export: what's included, delivered by link to the portal. Delete: what is removed, what Google tokens are revoked, timing | **Export my data** / **Delete my account** | Export preparing / ready / expired link. Delete requires typing "delete" (or confirming in chat); grace period shown; cannot be undone after it |
| S16 | Legal | Terms, privacy, Google Limited Use disclosure | Plain-language summary at the top, full text below; date and version | none | Static, cached; linked from S1, S2, S6 and the footer |

Chat surfaces (no screen, but must be designed): welcome after S4; first-run result card; short questions with WhatsApp buttons and numbered-reply fallback; AI-plan link message; routine proposals; "not invited" reply; "send me a new link" reply.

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
2. **One job per screen.** One heading, at most three short lines, one primary button in the thumb zone, a quiet secondary link. No more than four web screens before WhatsApp in path A.
3. **Show the WhatsApp chat, in Rift colours.** User bubbles in `brand`, Rift bubbles in `mist`, like the site. The handoff screen (S4) shows the exact message the user will send.
4. **Honest progress.** Counts and periods ("Read 214 events and 1,032 emails from the last 90 days"), sources on every fact, uncertain facts off. Town's empty-state honesty, Fo's speed.
5. **Trust in the layout, not in a badge.** Every permission screen says what Rift reads, what it never does without asking, and how to undo it. The "never sends without asking" promise sits next to every connect button.
6. **Texture as identity.** Blue dither and dotted grid as a quiet background behind the S1 promise and the "You're connected" moment. Keep forms on plain white for legibility.
7. **Accessible by default.** 16 px body minimum, 44 px targets, visible focus ring (`brand/60`), no colour-only status (icon + word), `prefers-reduced-motion`, works at 200% zoom and with large system fonts.

---

## 7. Conflicts and open questions for the ADRs

These need a decision; this page does not change the ADRs.

1. **Passkeys vs recovery identity.** The brief says no passkeys in v1, but ADR-0015 §6, ADR-0011 (Auth) and PRD ON-8a say "passkey or Google". Without passkeys, Google sign-in is the only non-WhatsApp sign-in. Path A users have it automatically. Path B users who decline Google cannot meet ON-8a. Options: (a) make Google required before onboarding is "complete" in B; (b) let a verified recovery email with a magic link count as a sign-in method; (c) accept that some B users have no recovery. Recommended: (b), and update ADR-0011/0015 and ON-8a to drop passkeys from v1.
2. **Code length.** The brief's example code (5 characters, ~25 bits) is below ADR-0015's ≥ 40 bits. Use 8 Crockford base32 characters.
3. **Who pays for the first read in path A.** The read starts at sign-up, before any AI plan is connected, so it runs on Rift's onboarding model and budget. The first-run brief assumed the user's own plan. Needs a cost test (already a question for Adarsh) and a cap (for example, metadata only plus at most N bodies).
4. **Unverified-app cap accounting.** Confirm with Google whether revoked or denied grants count towards the lifetime 100-user cap. Until confirmed, gate Google behind the invite check and treat every grant as a used slot.
5. **Email as the only re-engagement channel for A-users who never message on WhatsApp.** Needs a sending domain and a short, opt-out-able sequence (one reminder after 24 h, one after 72 h, then stop).
6. **Allowlist key for B.** Invited email (A) vs invited phone number (B). Recommended: invite codes work in both; an invite code inside the wa.me text is enough to admit a B user.
7. **Mascot and name step (ON-9, P2).** Keep out of the v1 sign-up path; offer later in chat or Settings.

## Sources

- Team Notion: Agent Flow Maps, Agent Onboarding Flows, Onboarding flow, First run, Product direction [N]
- Rift website repo: `app/globals.css`, `app/layout.tsx`, `app/components/ui/*`, `public/*`
- Poke: [docs](https://poke.com/docs) · [release notes](https://poke.com/docs/release-notes) · [TechCrunch 2026-07-24](https://techcrunch.com/2026/07/24/why-cognition-bought-poke-ai-personality-is-becoming-a-competitive-advantage/) [S] · [layer3labs guide](https://www.layer3labs.io/guides/poke-ai-explained) [S]
- Competitor sources: see [competitors.md](competitors.md#sources)
- Google, WhatsApp, NN/g, Baymard, W3C: linked inline in §3
