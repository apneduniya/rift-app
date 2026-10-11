> Status: Research · 2026-10-12

> **Decisions after this research (Adarsh, 2026-10-12):** (1) Connecting the user's own Claude or ChatGPT/Codex plan is **mandatory**, so the "pending Google" limited mode in §2 is replaced: nobody uses Rift without an account and a connected plan (see [byo-plan-onboarding.md](byo-plan-onboarding.md)). (2) Accounts with Google granted but WhatsApp never sent are **not deleted automatically** (row "path A incomplete" in §4 is overruled).

# Chat-first onboarding: unknown senders, the pre-Google state, non-invited numbers and retention

Research input for PRD ON-1 … ON-8a, [ADR-0002](../adr/0002-messaging-channel.md) and [ADR-0015](../adr/0015-identity-and-onboarding-linkage.md). It builds on [onboarding-research.md](onboarding-research.md) §4.4–4.5 and §7 items 7–8, which left open what a WhatsApp-first user may do before linking Google and when incomplete accounts are deleted. ADRs decide; this page recommends.

**Source tags.** **[P]** primary: the vendor's own page, statute or regulator text, opened on 2026-10-12 unless noted. **[S]** secondary: press, review, blog, or a search-result summary of a page that could not be opened (for example, OpenAI's help centre returned HTTP 403). **[N]** the team's own Notion captures (Agent Flow Maps, Agent Onboarding Flows, 9–10 Oct 2026). **[U]** not documented anywhere we could find. No personal data appears here. Published service phone numbers and support addresses are left out on purpose (AGENTS.md).

**Constraints taken as decided:** one shared Rift number on Baileys; Rift never messages a number that has not messaged first (ADR-0002 §3); the phone is verified by reverse OTP (the user sends a prefilled code); **Google sign-in is required for every user**; no passkeys; no web chat in v1; the beta is invite-only (allowlist, DEC-1); secrets never come in through chat (ADR-0015 §7).

---

## 1. What competitors do when an unknown or not-signed-up person messages them

### 1.1 Table

| Product | Chat channels (Oct 2026) | Unknown or not-signed-up sender | Free use before sign-up | When and how sign-up is asked | Tools gated until sign-in |
|---|---|---|---|---|---|
| **Meta AI in WhatsApp** | Built into WhatsApp | No sign-up: the WhatsApp account is the identity. A new chat opens with "a brief message outlining privacy and safety information, with links" to WhatsApp's privacy policy and Meta AI's terms, and a warning against sharing sensitive information [S webwise] | Unlimited chat (no published cap) [S] | Never; terms are shown in the first-chat notice [S] | Not applicable; Muse, the agent, is a separate US-only, 18+ product [P via competitors.md] |
| **ChatGPT on WhatsApp (1-800-ChatGPT)** | Ended 15 Jan 2026 outside the EEA. Back in the EEA from 13 Jul 2026 [P via competitors.md, OpenAI release notes] | Answers at once. "You do not need a ChatGPT account" [S getkanal, summarising OpenAI help]. Unlinked use was "comparable to using ChatGPT while not logged in": no images, no search [S lowyat, launch coverage] | Daily limits, never published. A warning comes "when approaching or reaching the limit" [S] | Optional account linking. "Linking a ChatGPT account provides higher limits" [S]. Help-page line: "By communicating with 1-800-ChatGPT, you agree to our Terms of Use and have read our Privacy Policy" [S, search snippet of OpenAI help]. A phone number cannot be unlinked later [S] | Images and search were missing when unlinked; minimum age 13 [S] |
| **Perplexity on WhatsApp** | Named among the bots leaving at Meta's 15 Jan 2026 cut-off [S gulfnews]. Treated as gone in competitors.md | Answered with no account or app [S iphonesoft, spurnow] | Rate-limited, number not published [S] | Not possible: "impossible to sync an existing Perplexity account" [S iphonesoft] | Deep Research was not available [S] |
| **Luzia** | Own app first; WhatsApp and Telegram second; agent mode on WhatsApp in Spain [S] | No account. "If you use LUZIA via WhatsApp or Telegram can start the conversation directly" [P terms]. Acceptance is implied: "By using the application… you consent to and accept them" [P] | Free limits not stated; Luzia+ has "Double the limits on chat interactions and use of tools" [P] | One wa.me link with "hola"; Google only when the user asks, through one link in chat [N] | Gmail and Calendar only after the link [N]. `/deleteMyData` works in WhatsApp [P]. Minimum age 13 (LATAM) or 14 (Europe) [P] |
| **Zapia** | Stopped replying on WhatsApp from 22 Dec 2025; now its own app with WhatsApp as a linked-device connector [P via competitors.md; S a24] | WhatsApp era: add the number as a contact and chat [S rionegro]. Today the app shows the chat before sign-in [N] | Not documented [U] | In the app, after you see the chat [N] | Not documented [U]. Retention is capped at 36 months; uploaded media kept "for a maximum period of 90 days" [P privacy] |
| **Folk** | iMessage, Telegram; WhatsApp "switching on country by country" [P faq] | Website chat (3 taps), then a prefilled text with a code; the text links the web answers to the chat [N] | "Chatting is unlimited on every plan, with an anti-abuse fair-use ceiling no person reaches"; the only free limit is 3 background tasks at once [P faq] | Google only when the user asks: one link in chat [N]. Two reminders set after three messages with nothing connected [N] | Background tasks are capped on free [P]. Account deletion wipes data "within seconds"; "Encrypted backups age out shortly after" [P] |
| **Tomo** | iMessage/SMS; no WhatsApp | The user picks one of two first messages; the link carries a hidden code; "the chat makes the account" [N] | Not stated; "Some features require payment" [P terms] | Texting is use: "By accessing or using the Service, you agree to be bound by these Terms" [P]. Later web log-in uses the number that texted [N] | 13+, under-18s only with a parent's supervision [P]. "Reply STOP… to stop receiving text messages" [P] |
| **Pally** | iMessage, RCS, SMS, Telegram; WhatsApp only as a read source [P via competitors.md] | One button opens Messages with "Hey Pally!" and a code; no form [N] | Free product [P via competitors.md] | Not captured; texts need a phone the test number lacked [N] | 18+ only [P privacy]. "Reply STOP to opt out" [P]. "We keep your data while your account is active" [P] |
| **Poke** | Apple Messages, Telegram, RCS; WhatsApp "temporarily unavailable (except in Italy and Brazil)" [P via competitors.md] | Docs say sign up on the web, then message Poke [P docs]. What an unregistered number gets is not documented [U] | Free plan "never stops responding"; it "keeps helping in a lighter mode until it resets" [P usage docs] | Nine web steps, including Google consent and a price screen, before the first text [N] | Integrations are connected in web set-up [N]. Retention "no longer than reasonably necessary" with no fixed periods [P privacy] |
| **Town** | WhatsApp via the official API; own app | WhatsApp is linked from the account's integrations page: "you'll send a quick first message to start the thread" [P docs]. An unknown number is not documented [U] | Free 30 chats a month [P via competitors.md] | Google sign-up is the first tap [N] | "Replies within a window after you message it" [P docs]; cannot brief proactively or join groups [P via competitors.md] |
| **Instinct** | iMessage, WhatsApp, calls | Web sign-in with a phone number and SMS code first, then the WhatsApp number is linked [N]. Invite-only; waitlist when capacity is full [S layer3labs, review blogs] | After linking: 4 reminders after 3 messages, nothing connected [N] | Google only when a task needs it; the link asks for phone sign-in first on a new browser [N] | Inbox and calendar wait for Google [N] |
| **Fo (Wajo)** | Text, iMessage, Telegram, email, calls; no WhatsApp | Web sign-up first [N]; an unknown number is not documented [U] | Free "Mini" plan [N] | Gmail and Calendar on screen 2 [N] | Everything waits for sign-up [N] |
| **Lindy** | Slack, iMessage/SMS; no WhatsApp | Web sign-up; phone verified by a code Lindy sends; then "Lindy sends you your first message, already personalized with context from your email and calendar" [P docs] | US$50 free credits [N] | At sign-up [N] | Unknown numbers not documented [U] |
| **Martin** | Call, SMS, WhatsApp, email, Slack | Sign-up, three survey taps, then a paywall with no skip [N]. The phone is set up from the dashboard [S] | 7-day trial behind the paywall [N] | Before any chat [N] | Everything waits for payment [N] |

### 1.2 What the evidence says

1. **Three patterns.**
   - **Channel identity is the account.** Meta AI, ChatGPT, Perplexity, Luzia and Zapia in its WhatsApp era answered the first message straight away with no sign-up. They used soft, unpublished limits and offered account linking only as an upgrade. All four third-party bots in this group were pushed off the official WhatsApp API in SG/IN (ADR-0002).
   - **A code in the first text.** Folk, Tomo and Pally: the website writes the first message, the chat creates or links the account, and value comes before any connection.
   - **Web account first.** Poke, Town, Lindy, Fo, Martin and Instinct. None of them documents what a stranger who texts the number receives [U].
2. **Nobody hard-walls chat behind sign-up once the person is admitted.** Caps are soft: "fair-use ceiling" (Folk), "lighter mode" (Poke), daily limits with a warning (ChatGPT). Connections and background work are gated; conversation is not.
3. **Terms are captured as browsewrap in chat.** A first-chat notice says messaging means agreement (Meta AI, ChatGPT [S]; Tomo and Luzia terms [P]). No chat-native product we found asks for an explicit "I agree" in the chat.
4. **Opt-out keywords are standard on SMS** (Tomo and Pally: STOP; Pally also HELP) [P]. One WhatsApp assistant has an in-chat delete command (Luzia `/deleteMyData`) [P].
5. **No assistant publishes a deletion period for abandoned or incomplete sign-ups** [U across Poke, Pally, Instinct, Luzia, Zapia, Folk, Tomo]. Their policies say "while your account is active" or "no longer than reasonably necessary". Rift has to set its own (§4).
6. **Age floors vary.** Pally 18+, Tomo 13+ with supervision, Luzia 13/14, ChatGPT 13+. Rift's family product handles children's data, which raises the bar (§5).

---

## 2. Recommendation: what a WhatsApp-first user can do before linking Google

State name: **`pending_google`**. The number is verified (an allowlisted number messaged, or a valid invite code came in the wa.me text). Google is not linked yet. Onboarding is incomplete (ON-8a). This refines onboarding-research §7 item 8 ("reminders and simple answers only; no routines, no AI plan, no portal") and does not contradict it.

### 2.1 Capability list

| Capability | Before Google | Why |
|---|---|---|
| Chat, general questions, explanations, drafting text for the user to copy | **Yes**, on Rift's onboarding model (ON-5a) | Value before the ask (ON-5); every competitor in §1 allows chat |
| Reminders to self, one-off and simple recurring (e.g. "swim Fridays 4pm") | **Yes**, up to 10 active | The proven first win: 2–4 reminders after 3 messages (Folk, Instinct [N]) |
| Lists and notes (shopping, packing, "remember that…") | **Yes** | Internal and harmless; no outward effect (ADR-0010 §1) |
| Memory | **Yes, provisional.** Facts the user states are kept and confirmed in chat; no inference from outside sources | FR-6 and DEC-18 still apply; nothing is imported |
| Voice notes, photos, forwarded text to turn into reminders or lists | **Yes**, with untrusted content fenced (AGENTS.md) | Onboarding Notion: "still produce a useful answer from a forwarded note" |
| Read-only web lookups (opening hours, a fact) | **Optional**, only if the tool is already read-only and cheap | Useful, but adds cost and risk before identity is complete |
| Calendar and Gmail, morning brief, any Google data | **No**. Needs Google | Required step; the scopes do not exist yet |
| Routines and scheduled briefs (ON-7) | **No** | They depend on Google data and the proactive budget |
| Outward actions: messages or emails to others, invites, bookings, purchases | **No** | ADR-0010; no recovery identity yet |
| Connect AI plan (ON-5a) | **No** | Needs the portal, which needs Google sign-in (ADR-0011) |
| Portal, magic link, export page | **No**. "Delete my data" works in chat | Portal sign-in is Google (ADR-0015 §6) |
| Adding Rift to a group, household invites, personal WhatsApp linking | **No** | Trust and consent steps belong to complete accounts (ADR-0002 §7–8, ADR-0015 §5) |
| Vault and "bring your logins" | **No** | Secrets never via chat; vault needs the portal (ADR-0017) |

### 2.2 Message caps

- **Fair use: 40 user messages a day.** This is a soft cap. When it is reached, Rift sends one line saying it will pick up tomorrow; reminders already set still fire. Precedent: Folk's fair-use ceiling and Poke's "lighter mode" [P]. The number is a starting point for cost tests (onboarding-research §7 item 4).
- **At most 10 active reminders and no recurring reminder more often than daily** before Google.
- **14-day onboarding window.** If Google is still not linked 14 days after the first message, Rift takes on no new tasks. Existing reminders keep firing. Any new request gets the one-line "finish setup" reply with a fresh link. This is a response to the user's own message, not a proactive nudge.

### 2.3 How and when Rift asks for Google

1. **Not in the first reply.** The first reply welcomes, gives the privacy line and asks one question (ON-4, ON-5).
2. **First ask comes right after the first confirmed result**, in the same message as the confirmation: "Done… One step left to finish setting up." Frame it as required, say why in one line (calendar, plus a way back in if WhatsApp has a problem), and give one signed link (10–15 min TTL, ADR-0015 §4).
3. **Unprompted re-asks: at most two more, ever**, and always added to a reply the user asked for, never sent on their own:
   - once at the start of the next conversation (a new message on day 2 or later);
   - once when the 14-day window closes, attached to whatever the user asked.
4. **Contextual asks have no count but are one line.** When the user asks for something that needs Google (calendar, mail, routine, portal, sending), say what is missing and give a fresh link. At most once per kind of task per day.
5. **Never** a standalone "you haven't finished setup" message, a timer-based nudge, or guilt copy. "Send me a new link" always works.

---

## 3. Recommendation: non-invited people messaging the Rift number

1. **Decide before any model runs.** The gateway checks the allowlist or a valid invite code in the text (ADR-0015 §3). For a non-invited sender, no model call, no transcription, no media download, no memory write. The message body is discarded once the check is done.
2. **One fixed reply with the waitlist link.** It is byte-identical for every reason: never invited, invite expired or used, account previously deleted and no longer allowlisted, bad or edited code. That makes "no enumeration" concrete: the reply never says whether a number, code or person is known.
3. **Rate limits.**
   - Per number: one waitlist reply, then silence for 12 months (PRD ON-3: "one polite reply… nothing else").
   - Global: a budget on replies to strangers (start at 20 an hour, with send jitter). When it is used up, Rift stays silent; replies are not queued. This protects the shared number (ADR-0002 §3), since bursts to strangers look like spam.
   - Code attempts: at most 5 failed invite-code tries per number per 24 h; after that, the same waitlist reply (or silence if one was already sent).
4. **Store only** a keyed hash of the number (HMAC with a server secret, so it cannot be reversed by brute force on its own) plus the time of the reply. Delete it after 12 months; its only purpose is to keep the one-reply rule.
5. **Groups.** Never send a waitlist reply into a group. Unknown members in a group Rift has joined follow ADR-0002 §7 (mention-only, lowest trust); Rift never invites them.
6. **The waitlist itself is on the web.** The link opens a form asking for an email address only. Nothing typed in WhatsApp is put on the waitlist.
7. **Revealing status to the sender is fine.** An allowlisted number that messages is told it is in, because the inbound message proves the sender owns that number. Enumeration means revealing *other* people's status, which never happens.

---

## 4. Recommendation: data retention for accounts that never finish setup

### 4.1 Legal grounding

| Regime | What it says | What it means for Rift |
|---|---|---|
| **India, DPDP Act 2023 s.8(7)–(8)** | Erase personal data when consent is withdrawn "or as soon as it is reasonable to assume that the specified purpose is no longer being served, whichever is earlier", unless another law requires retention; the processor must erase too. The purpose is deemed no longer served if the person does not approach the fiduciary or exercise rights for a *prescribed* period [S dpdpa.com and other reproductions of the Act text] | An unfinished account whose owner has gone quiet is the textbook "purpose no longer served" case |
| **DPDP Rules 2025, Rule 8(1) and Third Schedule** (G.S.R. 846(E), 13 Nov 2025) | Prescribed inactivity periods exist **only** for e-commerce entities with ≥2 crore users, online gaming intermediaries with ≥50 lakh, and social media intermediaries with ≥2 crore: "Three years from the date on which the Data Principal last approached…" [P gazette] | **Rift is not in the Third Schedule.** No prescribed period applies; the general purpose-served test in s.8(7) does |
| **Rule 8(2)** | "At least forty-eight hours before completion of the time period for erasure… inform the Data Principal that such personal data shall be erased… unless she logs into her user account or otherwise initiates contact" [P gazette] | Not binding on Rift (it applies to Third Schedule classes), but a good pattern. Rift adopts a pre-deletion warning as good practice |
| **Rule 8(3)** | Retain "such personal data, associated traffic data and other logs of the processing for a minimum period of one year from the date of such processing, for the purposes as specified in the Seventh Schedule", then erase. The gazette's illustration says this holds "even if X deletes her account" [P gazette] | **Cuts against "delete everything at day N".** The Seventh Schedule lists State uses (sovereignty, security, legal functions) and the Significant Data Fiduciary assessment, so how far this reaches is contested. Recommend: delete *content* on schedule, keep *content-free processing logs* for 12 months, access-restricted. **Needs legal review** |
| **Rule 3 (notice)** | The notice must stand alone, in clear and plain language, with "an itemised description of such personal data" and purpose, and a link to withdraw consent "with the ease of doing so being comparable to that with which such consent was given" [P gazette] | The first-reply privacy line links to a Rule 3 notice; "delete my data" in chat is as easy as the first message |
| **Rule 10 (children)** | "verifiable consent of the parent is obtained before the processing of any personal data of a child"; "adult" means 18 or over [P gazette] | Beta is 18+; parents mentioning their children is a separate legal question (§5) |
| **Commencement** | Rules 1, 2, 17–21 apply from publication; Rule 4 after one year; "Rules 3, 5 to 16, 22 and 23 shall come into force eighteen months after" publication, i.e. about 13 May 2027 [P gazette r.1; date per S commentary] | Not yet in force for Rift's obligations. **Design to it now** so the beta does not need rework |
| **Singapore PDPA s.25** | Cease to retain personal data "as soon as it is reasonable to assume that the purpose… is no longer being served… and retention is no longer necessary for legal or business purposes"; there is no fixed period; data "must not be kept… 'just in case'"; anonymisation counts as ceasing to retain; organisations should keep a written retention policy and give reasons for long periods (Advisory Guidelines ch. 18, ¶18.1, 18.2–18.4, 18.8, 18.14, 2019 revision) [P PDPC] | Same standard: short, written and justified periods; anonymised aggregates are fine |
| **GDPR Art. 5(1)(e)** (reference only) | Personal data "kept in a form which permits identification of data subjects for no longer than is necessary for the purposes" [S, standard text; EUR-Lex not opened] | Same principle; useful if EU users ever appear |
| **Google OAuth** | Refresh tokens stop working when "not been used for six months"; an app with publishing status "Testing" gets "a refresh token expiring in 7 days" [P Google OAuth docs] | If the OAuth app is in Testing, a Google-first user's token dies on day 7 regardless, so the email reminders must fit inside 7 days. Deletion must **call Google's revoke endpoint**, not just drop the row. A revoked grant probably still counts against the 100-user cap (onboarding-research §7 item 5) |

**Industry practice.**

| Practice | Source |
|---|---|
| Unactivated forum accounts purged after 14 days by default | Discourse [S] |
| Unfinished council portal sign-ups deactivated after 28 days | Staffordshire County Council [S] |
| A university closes inactive application accounts after 21 days, with an email reminder first | University of Sussex [S] |
| Personal accounts may be deleted after 2 years of inactivity, with "multiple notifications over the months leading up to deletion" | Google [S, via search of Google's help page and blog] |
| Uploaded media kept 90 days; overall retention capped at 36 months | Zapia [P] |
| Deletion "within seconds", backups age out | Folk [P] |
| Keeps data "while your account is active" | Pally [P] |

Short windows of 2–4 weeks for unfinished sign-ups are normal. Consumer AI assistants publish no specific period.

### 4.2 Recommended schedule

"Content" means chat messages, memory facts, reminders, lists, notes, media and Google-derived data. "Processing log" means a keyed-hash user id, event type, timestamp and outcome, with no message text, no Google data and no raw number.

| Situation | Kept while waiting | Deleted when | Warning before deletion | What remains after |
|---|---|---|---|---|
| **Non-invited sender** | Keyed hash of the number and time of the waitlist reply | 12 months after the reply, so "one reply" (ON-3) holds for a year | None | Nothing |
| **Invited, no consent "OK" yet** (direct message without a website code, §5) | The hashed number only | 7 days | None | Nothing |
| **Web session or reverse-OTP code never used** | Session row, hashed code | 24 h after the 15-minute expiry | None | Nothing |
| **WhatsApp-first, Google never linked** (`pending_google`) | Number, chat, provisional memory, reminders, lists | **30 days with no inbound message.** Reminders firing do not count as activity. A user who keeps messaging stays in the day-14 limited mode (§2.2) and keeps their data, because the purpose is still being served. Accounts that sent STOP follow the same schedule | **One** WhatsApp message 7 days before (skipped after STOP); any reply keeps the account and restarts the clock | Content-free processing log for 12 months (Rule 8(3), pending legal review). Invite stays valid if not expired |
| **Google granted, WhatsApp never sent** (path A incomplete) | Account, Google tokens, first-read results | **Day 14** after the grant. If the OAuth app is still in Testing: first-read data and tokens go at day 7, when the token dies anyway, and the shell account at day 14 | Email from Rift's domain: **one** resume reminder at 24 h (ADR-0015 §2a: "at most one reminder email") plus **one** deletion notice at day 11, which is a separate category for the same reason as §4.3. Both have a one-click "delete now" link; the reminder has an unsubscribe | Token revoked at Google; content-free log for 12 months. Invite marked reusable by the inviter |
| **User says "delete my data"** (either state) | n/a | Live data at once after confirmation; backups age out within 35 days | Confirmation step (ADR-0015 §8) | Content-free log for 12 months. If the number returns and is still allowlisted, it starts fresh |
| **Self-declared or detected under 18** | n/a | At once | None; one short reply | Nothing beyond the log entry that the account was closed |
| **Waitlist email (web)** | Email address | When invited, or 12 months after joining, whichever is first | One "still interested?" email at 11 months | Nothing |

### 4.3 Can Rift send the WhatsApp deletion warning?

- **Reply-first allows it.** ADR-0002 §3 bans *initiating* a chat with an identity that has never messaged Rift, and unsolicited *welcome* messages. A `pending_google` user has messaged Rift and verified the number, so the chat already exists. ADR-0002 says nothing about a 24-hour window: that is a WhatsApp Cloud API rule, not a Baileys one.
- **Why it is needed.** A `pending_google` user has no email address on file, so WhatsApp is the only way to warn them.
- **It is not the "nagging" that onboarding-research §4.5 rules out.** That rule covers reminders to *finish setup*. A notice that data is about to be erased is a different category: it protects the user (Rule 8(2) pattern) and offers no upsell.
- **Ban-hygiene guard rails.**
  - At most one warning per account, ever.
  - It counts against the per-user daily proactive cap.
  - Sent only within the user's local daytime and outside quiet hours.
  - Skipped if the user sent STOP; the account is erased on the same schedule without a warning (the STOP reply says data is saved "for now").
  - Batched with jitter across the number, with a global daily cap on warnings.
  - If the message bounces or the user has blocked Rift, erase on schedule anyway.
- **Path A users** (Google but no WhatsApp) get email only. Rift must never message the number they have not sent from.

---

## 5. Best-practice checklist for chat-first onboarding

| # | Practice | Rift rule |
|---|---|---|
| 1 | **First reply length** | At most 4 short lines, under about 60 words. One message, not a burst. WhatsApp "typing" is fine; no read-receipt games |
| 2 | **Tone** | Plain, warm, short, sentence case. No jargon (OAuth, scopes, CLI). A dry line is fine; never roast the user (onboarding-research §6.2) |
| 3 | **Value before the ask** | The first reply asks one question. The Google ask comes after the first confirmed result (ON-5) |
| 4 | **One ask per message** | Never combine a question with a link plus another question. The confirmation-plus-Google-link message has exactly one ask |
| 5 | **Buttons and numbered options** | Numbered options that also accept free text; buttons only as an enhancement (ADR-0002 §6). At most 3 options |
| 6 | **Consent and privacy notice in the first message** | One line: what Rift keeps, why, and how to delete it, plus a link to the Rule 3 notice. Website arrivals have already seen the notice next to "Say hi on WhatsApp" with "By sending this, you agree to the Terms and Privacy Notice", so sending the prefilled message is the affirmative action. **Direct messages without a website code** get the notice plus "Reply OK to start" before anything beyond the hash is stored (DPDP s.6 asks for a "clear affirmative action" [S]; confirm with counsel) |
| 7 | **ToS acceptance capture** | Record the terms and notice version, timestamp, channel and the inbound message id that carried the acceptance. Repeat as **clickwrap** on the Google-link page (S5: "I agree" next to Continue with Google), logged the same way. Material changes are re-accepted on the next message |
| 8 | **Age gate** | Beta is 18+. Stated in the notice and in the clickwrap. If a user says they are under 18, or it is clear, send one reply, process nothing more and delete (§4.2). Competitor floors range from 13 (ChatGPT, Tomo, Luzia LATAM) to 18 (Pally, Meta Muse) |
| 9 | **Children's data** | Parents naming children ("Ava has swim") is the core use case. Treat child details as the parent's own data, minimal by default. **Ask counsel** whether DPDP Rule 10 verifiable parental consent applies where the adult user is the parent providing the data (Rule 10 has not commenced yet) |
| 10 | **Language detection** | Reply in the language of the user's message: English, Hindi, Hinglish, Tamil, Malay and Mandarin are expected in SG/IN. Keep a stored preference after the first confirmed language. System copy (notice, waitlist, STOP, delete) is pre-translated, not generated |
| 11 | **STOP** | A gateway keyword handled without the model: STOP, UNSUBSCRIBE, "stop messaging me" and local equivalents. It mutes all proactive messages (reminders included, after a confirmation that says so) and keeps the data. START undoes it. One confirmation reply. Precedent: Tomo and Pally on SMS [P]; Meta's business policy requires honouring opt-outs "either on or off WhatsApp" [P] |
| 12 | **"Delete my data"** | Separate from STOP. Matched by keyword or intent, then a confirmation ("Reply DELETE to confirm"), then erasure per §4.2. Works in every state, including `pending_google`. Precedent: Luzia `/deleteMyData` [P]; ADR-0015 §8 |
| 13 | **Secrets and IDs** | Never ask for passwords, OTPs, card numbers or ID numbers in chat. The gateway redacts pasted secrets (ADR-0015 §7); Meta's business policy says the same about card and ID numbers [P] |
| 14 | **Save "Rift" as a contact** | Send a vCard in the welcome so the chat is named (onboarding-research §1) |
| 15 | **Honest limits** | Say what Rift cannot do yet in one line when asked ("I can't see your calendar until you sign in with Google"), the way Town states its WhatsApp limits [N] |
| 16 | **Resume, never restart** | Every step is saved (ON-8); "new link" re-issues a signed link; never re-ask a confirmed fact (FR-8) |

---

## 6. Flows

### 6.1 (a) Invited, Google not linked

```mermaid
flowchart TD
  inb["Inbound 1 to 1 WhatsApp message"] --> gate{"Allowlisted number or valid invite code?"}
  gate -->|"No"| notinv["Not invited flow b"]
  gate -->|"Yes"| src{"Arrived with a website code after seeing the notice?"}
  src -->|"Yes"| welcome["Welcome reply with privacy line, delete hint, vCard and one question"]
  src -->|"No"| okask["Short notice with terms link. Reply OK to start"]
  okask -->|"OK"| welcome
  okask -->|"No reply in 7 days"| purge0["Delete the hashed number"]
  welcome --> job["User describes a job"]
  job --> value["First useful result such as reminders or a list, confirmed back"]
  value --> ask["Same message asks once to finish setup with Google. Signed link valid 15 minutes"]
  ask -->|"Taps link, accepts terms, grants"| done["Account complete. First read starts. AI plan offer and routines follow"]
  ask -->|"Does not link"| pend["pending google state. Chat, reminders to self, lists, notes and general answers on the onboarding model"]
  pend -->|"Asks for calendar, mail, routines, portal or sending"| ctx["One line on what is missing plus a fresh Google link"]
  ctx --> ask
  pend -->|"40 messages today"| cap["Pause new work until tomorrow. Reminders still fire"]
  cap --> pend
  pend -->|"Day 14 without Google"| limited["No new tasks. Reminders continue. Link on request"]
  pend -->|"23 days with no message from the user"| warn["One warning message. Reply anything to keep"]
  limited --> warn
  warn -->|"User replies"| pend
  warn -->|"No reply"| erase["Erase content. Keep content free log for 12 months"]
  pend -->|"STOP"| mute["Mute proactive messages. Data kept. START undoes"]
  pend -->|"delete my data"| del["Confirm with DELETE, then erase"]
```

### 6.2 (b) Not invited

```mermaid
flowchart TD
  inb["Inbound message to the Rift number"] --> kind{"Group or 1 to 1?"}
  kind -->|"Group"| grp["Group rules in ADR-0002 section 7. Never a waitlist reply in a group"]
  kind -->|"1 to 1"| gate{"Allowlisted number or valid invite code?"}
  gate -->|"Yes"| inv["Invited flow a"]
  gate -->|"No"| drop["Discard the message body. No model, no media download, no memory"]
  drop --> seen{"Waitlist reply sent to this number in the last 12 months?"}
  seen -->|"Yes"| silent["Stay silent"]
  seen -->|"No"| budget{"Global stranger reply budget left this hour?"}
  budget -->|"No"| silent
  budget -->|"Yes"| reply["One fixed reply with the waitlist link. Same text for every reason"]
  reply --> store["Store keyed hash of the number and reply time. Delete after 12 months"]
  silent --> store2["Update the hashed counter only"]
```

---

## 7. Example message copy

Placeholders in braces; final copy goes through product review. No emojis in system copy.

**Welcome (invited, arrived with a website code)**

> Hi, I'm Rift. You're in.
> I help with the everyday stuff: reminders, lists, plans for the week.
> I keep what you send me so I can help. Say "delete my data" any time. Privacy: {notice_link}
> What's one thing I can take off your plate this week?

**Notice first (invited, messaged directly without a code)**

> Hi, I'm Rift. Before we start: I keep what you send me so I can help, and you can delete it any time. Rift is for adults 18+.
> Terms and privacy: {notice_link}
> Reply OK to start.

**First result, with the one Google ask**

> Done. I'll remind you Fridays at 3:30pm about swim, and Tuesdays at 4pm about chess.
> One step left to finish setting up: sign in with Google. It lets me see your calendar, and it's how you get back in if WhatsApp ever has a problem.
> {google_link} (works for 15 minutes. Say "new link" any time.)

**Contextual ask (user asked about their calendar)**

> I can't see your calendar yet. Sign in with Google and I'll check Thursday for you: {google_link}

**Fair-use cap**

> That's a lot for one day. I'll pick up new things tomorrow morning, and your reminders still go out as planned.

**Day 14, attached to the user's request**

> I'll keep your reminders going, but I can't take on new things until setup is finished. It's one tap: {google_link}

**Deletion warning (the only one)**

> Hi, it's Rift. We haven't talked in a while and setup isn't finished, so I'll delete your reminders and notes on {date}.
> Reply anything to keep them, or say "delete my data" to remove them now.

**Not invited (identical in every case)**

> Hi, thanks for messaging Rift. We're invite-only for now. You can join the waitlist here: {waitlist_link}

**STOP**

> Done. I won't send reminders or updates. Your things are saved for now. Say START to turn them back on, or "delete my data" to remove everything.

**Delete my data**

> This deletes your reminders, notes and our chat, and disconnects Google if it's linked. It can't be undone. Reply DELETE to confirm.

> Deleted. Thanks for trying Rift.

**Under 18**

> Thanks for telling me. Rift is for adults only for now, so I've deleted what you sent. Take care.

**Path A email (Google granted, WhatsApp never sent), 24 h, the only reminder**

> Subject: Say hi to Rift on WhatsApp
> Your Rift account is almost ready. Tap below and press send in WhatsApp. That's the last step.
> {resume_link}
> Not for you? {delete_now_link} · {unsubscribe_link}

---

## 8. Open points for the ADR owners

1. **Rule 8(3) one-year log retention.** Confirm with counsel whether it applies to Rift and in what form (content-free logs proposed). Affects ADR-0013 and ADR-0015 §8.
2. **Consent mechanics under DPDP s.6.** Decide whether sending a prefilled message from a page that shows the notice is enough, or whether every direct-message arrival needs "Reply OK" (recommended above).
3. **Children's data supplied by parents.** Rule 10 applies from about May 2027; get a view before general availability.
4. **OAuth publishing status.** If the app stays in Testing during the beta, the 7-day token life sets the path-A timetable; production (unverified) avoids this but uses cap slots.
5. **Path-A email count.** ADR-0015 §2a allows "at most one reminder email"; onboarding-research §7 item 7 proposed two (24 h and 72 h). This page follows the ADR (one at 24 h) and adds a separate day-11 deletion notice. Decide and align both documents.
6. **Update PRD ON-3 and ON-8 and ADR-0015 §2a, §3 and §8** with the waitlist reply rules (one reply per number per 12 months), `pending_google` limits and the §4.2 schedule once accepted.

---

## Sources

Opened on 2026-10-12 unless tagged otherwise.

- Law and regulators [P]: [DPDP Rules 2025, Gazette G.S.R. 846(E), 13 Nov 2025](https://egazette.gov.in/WriteReadData/2025/267650.pdf) (r.1, 3, 8, 10; Third and Seventh Schedules) · [PDPC Advisory Guidelines on Key Concepts, ch. 18 Retention Limitation (9 Oct 2019)](https://www.pdpc.gov.sg/-/media/Files/PDPC/PDF-Files/Advisory-Guidelines/AG-on-Key-Concepts/Chapter-18-9-Oct-2019.pdf)
- GDPR [S]: [Regulation (EU) 2016/679, EUR-Lex](https://eur-lex.europa.eu/eli/reg/2016/679/oj) (not opened; standard Art. 5(1)(e) text)
- Law commentary [S]: [DPDP Act s.8 text reproduction](https://www.dpdpa.com/dpdpa2023/chapter-2/section8.html) · [King Stubb & Kasiva on retention](https://ksandk.com/data-protection-and-data-privacy/data-retention-deletion-dpdp-act-india/) · [Bar & Bench on commencement](https://www.barandbench.com/view-point/meity-notifies-final-digital-personal-data-protection-rules-2025) · [SCC Online](https://www.scconline.com/blog/post/2025/11/14/meity-notified-digital-personal-data-protection-rules-2025/)
- Google [P]: [OAuth 2.0 refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration) · [API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)
- Google [S]: [Inactive Google Account Policy](https://support.google.com/accounts/answer/12418290) (search result only)
- Meta and WhatsApp: [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/) [P] · [Webwise: what is Meta AI in WhatsApp](https://www.webwise.ie/news/explained-what-is-meta-ai-in-whatsapp/) [S]
- OpenAI: [ChatGPT on WhatsApp help article](https://help.openai.com/en/articles/10193193-chatgpt-on-whatsapp) (HTTP 403 when fetched; content via search snippets) [S] · [getkanal summary, read 2026-10-07 by its author](https://getkanal.com/blog/chatgpt-whatsapp) [S] · [Lowyat launch coverage](https://lowyat.net/2024/339702/use-chatgpt-via-whatsapp-messages) [S] · [Neville Hobson](https://nevillehobson.com/2024/12/19/using-chatgpt-with-whatsapp) [S] · OpenAI WhatsApp transition and EEA return: see [competitors.md](competitors.md#sources)
- Perplexity [S]: [iPhoneSoft](https://iphonesoft.fr/2025/05/05/perplexity-ai-debarque-whatsapp-ia-application-ni-compte) · [Spur](https://www.spurnow.com/en/blogs/how-to-use-perplexity-ai-on-whatsapp) · [Gulf News on Meta's ban](https://gulfnews.com/technology/no-more-chatgpt-and-perplexity-on-whatsapp-meta-bans-major-ai-chatbots-from-2026-1.500316016)
- Luzia [P]: [Terms](https://www.luzia.com/en/new/terms)
- Zapia: [Privacy](https://zapia.com/privacy) [P] · [A24 on leaving WhatsApp](https://www.a24.com/trends/whatsapp-cambia-siempre-la-forma-desgrabar-los-audios-este-anuncio-inesperado-n1509618) [S] · [Río Negro](https://www.rionegro.com.ar/redes/whatsapp-que-es-y-como-usar-zapia-el-asistente-de-ia-que-transcribe-audios-y-responde-mensajes-4332684/) [S]
- Folk [P]: [FAQ](https://www.folk.com/faq)
- Tomo [P]: [Terms](https://tomo.ai/terms)
- Pally [P]: [Privacy](https://pally.com/privacy)
- Poke [P]: [Docs](https://poke.com/docs) · [Usage and resets](https://poke.com/docs/usage-and-resets) · [Privacy](https://poke.com/privacy)
- Town [P]: [WhatsApp integration](https://www.town.com/docs/integrations/whatsapp)
- Instinct: [Privacy](https://instinct.com/privacy) [P] · [Layer3 Labs guide](https://www.layer3labs.io/guides/how-to-get-instinct-ai) [S]
- Lindy [P]: [iMessage and SMS](https://docs.lindy.ai/features/imessage-sms)
- Martin [S]: [eesel review](https://www.eesel.ai/blog/martin-ai-review)
- Unfinished sign-up practice [S]: [Discourse meta](https://meta.discourse.org/t/what-happens-when-a-user-does-not-verify-email-after-signing-up/284379) · [Staffordshire citizen portal FAQ](https://www.staffordshire.gov.uk/Advice-support-and-care-for-adults/Your-social-care-journey/Citizen-portal/FAQs/Q002.aspx) · [University of Sussex](https://sussex.ac.uk/pgapplication/signup.php)
- Internal: [onboarding-research.md](onboarding-research.md) · [competitors.md](competitors.md) · [ADR-0002](../adr/0002-messaging-channel.md) · [ADR-0015](../adr/0015-identity-and-onboarding-linkage.md) · [PRD](../product/prd.md) · Notion: Onboarding flow, Agent Flow Maps, Agent Onboarding Flows [N]
