# The "connect useful apps" step: what others do, Rift's top 5, and the UI pattern

> Status: Research · 2026-10-12

> Owner: Adarsh (tech). Question: in the decided onboarding (1 name + Google or email sign-in · 2 connect AI plan · **3 optional "connect useful apps"** · 4 WhatsApp), which apps should step 3 recommend, how should it look, and how are apps offered again later in WhatsApp?
>
> Tags: **[P]** primary (the vendor's or standard-setter's own page, read 2026-10-12); **[S]** secondary (press, third-party blog, search summary, or a page that would not open). **[team]** = the team's own hands-on sign-ups recorded in [onboarding-research.md](onboarding-research.md) and [competitors.md](competitors.md) (9–10 Oct 2026). **Unknown** = not found. Words follow [naming.md](naming.md) §2.9: users see *Connections* and *apps*; code says `connector` and `connected_account`.

## Summary

1. **Market pattern.** Products that put apps in onboarding ask for **email and calendar only**, and let users skip:
   - Poke: "Set up later".
   - Lindy: step 3, skippable.
   - Town: Gmail at sign-up.
   - Fo: Gmail + Calendar on screen 2.

   Everything else (Notion, Todoist, Slack…) lives in a **directory you search later**:
   - Poke recipes, Lindy "Browse all integrations", Town's integrations directory.
   - Claude's Connectors Directory, ChatGPT's app/plugin directory, Gemini's Connected Apps toggles.

   Only the big labs (ChatGPT, Claude) **bring an app into the chat in context**. No product we found shows a curated "top 5" during onboarding.
2. **Best practice.** All of the following agree: ask when the feature is needed, say why before the consent screen, handle partial grants by turning off only that feature, and re-ask only when the user shows intent. Sources: Google's OAuth guidance [P], NN/g [P], Appcues [S]. That argues for a **short, skippable step 3** plus **in-chat offers later**.
3. **Rift's top 5 for step 3** (4 cards; Google Calendar and Gmail share one Google consent, as ADR-0009 already decides):
   1. **Google Calendar** (direct)
   2. **Gmail** (direct, behind `signup_gmail`)
   3. **Outlook: mail and calendar** (Composio, Rift's own Microsoft app)
   4. **Notion** (Composio)
   5. **Todoist** (Composio)

   Slots 4–5 are the weakest fit for parents. They are there because they are the most-used list/notes apps that work on day one with **zero build**. Swap them using beta data.
4. **Not in v1, in priority order:**
   - **Apple iCloud Calendar:** Singapore is ~46% iOS, but there is no OAuth and no Composio toolkit. Show it as "Coming soon" to measure demand.
   - **Google Drive:** `drive.file` only.
   - **Swiggy/Instamart:** has an MCP server, but payments are "never" in v1.
   - **School apps:** Parents Gateway, ClassDojo and Seesaw have no public API; Classroom reaches parents as guardian emails, so Gmail covers it.
   - **Spotify:** 250k-MAU gate.
   - **Uber/Grab, grocery:** no usable public API.
5. **Data model.** Use one `connectors` catalog row per app. Adding an app is then **a catalog row plus the reviewed ADR-0010 mapping file**, with no new policy or UI code. This needs an ADR-0019 amendment, because today `account_provider` is `google` only.

---

## 1. How assistants present app connections

| Product | When | How many shown | Recommended or search | How it is described | Connect | Skip | Source |
|---|---|---|---|---|---|---|---|
| **Poke** | Onboarding step 6 is "connect email" (Gmail or Outlook) in a pop-up; other apps later as **recipes** | 2 in onboarding; ~12 named recipes in docs | Onboarding: fixed pair. Later: browse by category or search | "Browse and connect integrations to extend Poke with new capabilities from your favorite services"; a recipe is "a prebuilt template that handles the integration" | Recipe → **Get Started** → OAuth or API key | "Set up later" | [team]; [P docs](https://poke.com/docs), [P managing integrations](https://poke.com/docs/managing-integrations) |
| **Town** | **Sign-up is Google** (grants mailbox); "Get started" asks you to connect Gmail before the first routine; rest later | 1 at sign-up; ~50 in directory, 6 categories | Directory by category | "Connect the tools that matter most and your assistant works across all of them" | Google consent at sign-up | No (sign-up *is* the grant) | [team]; [P docs](https://town.com/docs) |
| **Lindy** | Onboarding step 3: Gmail and Calendar, skippable; rest later | 2 in onboarding; "1,000+ tools" | Later: **Add** + "Browse all integrations", search | First message "already personalized with context from your email and calendar" | OAuth or API key; enabling a tool turns on all its actions | Yes | [team]; [P integrations](https://docs.lindy.ai/integrations/overview) |
| **Fo (Wajo)** | Screen 2: Gmail + Calendar; six suggested tasks 15 s later | 2 | Fixed | Value shown right after ("here's what I found") | Google consent | Unknown | [team] |
| **Instinct** | Not in onboarding; asks for Google **only when a task needs it** | Unknown | In context | Unknown | Google Workspace (Calendar, Gmail, Drive, Docs, Tasks…) | n/a | [team]; [S eesel](https://www.eesel.ai/blog/instinct-ai-for-meeting-preparation) |
| **Luzia** | In chat when needed; Gmail + Calendar only (narrowest ask seen) | 2 | In context | Unknown | Google consent | n/a | [team] |
| **Martin** | Unknown (survey taps then paywall observed); docs say "Connect Martin to all your tools and services" | Calendar, inbox (up to 5 Gmail/Outlook), Slack | Unknown | Per capability ("check mail and draft replies") | Unknown | Unknown | [team]; [P docs](https://docs.trymartin.com) |
| **ChatGPT** | Later. Apps directory (moved into a **Plugin directory** 2026-07-09); ChatGPT can **suggest an app "at the right time"** or the user calls it by name | Directory | Both: directory + in-chat suggestion | Per app page | In-chat connect | n/a | [S launch post](https://openai.com/blog/introducing-apps-in-chatgpt); help page returned 403, [S](https://help.openai.com/en/articles/11487775) |
| **Claude** | Later. Connectors Directory; Settings → Connectors; "+" in chat. Once connected, Claude uses it "on its own when it fits" | Directory | Directory + search | Each page lists "use cases, read/write capabilities, and availability" | **Connect** → provider sign-in; inherits the user's own permissions | n/a | [P](https://support.claude.com/en/articles/11176164-use-connectors), [S directory](https://support.claude.com/en/articles/11724452-browsing-and-connecting-to-tools-from-the-directory) |
| **Gemini** | Later. Profile → **Connected Apps**: one toggle per app; Google apps switch on at once, no extra consent | Varies by device, country, account | Toggle list | Unknown | Toggle | n/a | [S digitalcitizen](https://www.digitalcitizen.life/how-to-connect-apps-to-gemini-a-complete-setup-guide/); [P Workspace admin](https://knowledge.workspace.google.com/admin/gemini/turn-google-apps-in-gemini-on-or-off) |
| **Notion AI** | Later. "AI connectors" (Slack, Google Drive, Gmail beta, Google Calendar, Outlook, Jira…) | ~10 | Settings list | "find and create content using info from third-party apps… cite the specific references" | Per-app connect | n/a | [S help category](https://www.notion.com/help/category/notion-ai-connectors) |
| **Meta Muse** | Later. Gmail and Google Calendar connectors at launch; each connection approved separately; one account per provider; third-party connector portal from 2026-09-18 | 2 first-party at launch | Unknown | "Search and read mail; sending is a separate write permission" | Per connection | n/a | [S postfa.st](https://postfa.st/blog/meta-muse-connectors-list), [S cryptobriefing](https://cryptobriefing.com/meta-muse-developer-connector-api-access/) |

**Takeaways for Rift**
- Email + calendar is the only thing anyone asks for up front, and the good flows make it skippable. A short, curated list in onboarding is **Rift's own choice, not a market copy**. Keep it small, and lead with Google.
- **Show what the assistant does with the app** in one line. Claude's "read/write" label and Muse's "sending is a separate permission" are the clearest examples.
- **Offer in context later** (ChatGPT, Claude, Instinct, Luzia). For Rift this happens in WhatsApp.

## 2. Best practices for permission priming and optional steps

| Rule | Source |
|---|---|
| "Use incremental authorization to request appropriate OAuth scopes when the functionality is needed"; "You should not request access to data when the user first authenticates." | [P Google OAuth best practices](https://developers.google.com/identity/protocols/oauth2/resources/best-practices) |
| Ask "in context"; "provide the user with relevant context and justification before requesting OAuth scopes." | same [P] |
| Users "may not grant all OAuth scopes you have requested": disable just that feature and explain; "You may only prompt the user again once they have clearly indicated an intent to use the specific feature." | same [P] |
| Unverified apps asking sensitive/restricted scopes: "100 new users in total… applies over the entire lifetime of the project, and it cannot be reset." | [P Google user cap](https://support.google.com/cloud/answer/15549945) |
| CASA re-validation is annual; tier can rise. Gmail restricted scope + server storage → Tier 2 [S]; reported cost from ~US$540 to several thousand per year [S]. | [S Google CASA](https://support.google.com/cloud/answer/13465431), [S openwearables](https://openwearables.io/blog/google-casa-oauth-verification-health-apps) |
| Avoid onboarding where possible; any skip must be "highly visible"; when asking for data, "Explain why you want that data and how it will be used". If you cannot explain the benefit yet, ask later. | [P NN/g mobile onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/) |
| "Users are more likely to grant permissions when they understand why they're needed"; always include a visible exit; let users manage permissions in settings. (No priming statistics in the article.) | [S Appcues](https://www.appcues.com/product-adoption-academy/mobile-app-onboarding-101/priming-users-to-grant-mobile-apps-permission) |
| A user-triggered ask beats a pre-emptive one ("users are expecting the request"). | [S UX Planet](https://uxplanet.org/why-permission-priming-is-good-ux-19c675754dbb) |
| Baymard: no relevant study found (their research is e-commerce checkout). | Unknown |

What this means for step 3:
- One screen, and **skip carries the same visual weight as connect**.
- One sentence per app saying what Rift does with it.
- The narrowest scopes.
- No app is required.
- Anything not connected is offered later only when the user asks for something that needs it.

## 3. Candidates, availability and the top 5

Composio availability was checked against [composio.dev/toolkits](https://composio.dev/toolkits) (1,607 toolkits) and each toolkit page (404 = not listed) on 2026-10-12 [P].

| App | How Rift connects | Composio toolkit | Verification / gate | Fit for SG/IN parents | v1? |
|---|---|---|---|---|---|
| **Google Calendar** | Direct (ADR-0009) | yes (not used) | `calendar.events` is not restricted; brand + sensitive-scope verification | Highest: the family week | **v1** |
| **Gmail** | Direct (ADR-0009) | yes (not used) | `gmail.readonly` is **restricted**: 100-user lifetime cap, then verification + annual CASA | Highest: school, bills and bookings arrive as mail; Classroom guardian summaries arrive here too | **v1**, behind `signup_gmail` |
| **Outlook (mail + calendar)** | Composio, **Rift's own Microsoft Entra app** (ADR-0019 §4) | yes: 282 tools, 5 triggers, mail + calendar [P](https://composio.dev/toolkits/outlook) | Microsoft **publisher verification** (Partner Program ID). Without it, consent shows "unverified", and work tenants with step-up consent block users [S](https://learn.microsoft.com/en-ca/entra/identity-platform/publisher-verification-overview) | High (team judgement): many parents' work mail and calendar | **v1** |
| **Notion** | Composio | yes [P](https://composio.dev/toolkits/notion) | Notion OAuth lets the user pick which pages to share [P](https://developers.notion.com/docs/authorization) | Medium-low: organised, tech-comfortable parents (family wiki, trip plans) | **v1** |
| **Todoist** | Composio (managed OAuth available) | yes: 76 tools, 1 trigger [P](https://composio.dev/toolkits/todoist) | none notable | Medium-low: overlaps Rift's own lists | **v1** |
| Microsoft To Do | Composio | yes [P](https://composio.dev/toolkits/microsoft_todo) | Same Entra app | Low-medium | v1 "More apps" |
| Google Tasks | Direct (Google stays direct, ADR-0019 §2), incremental | yes (not used) | `tasks` scope; sensitivity not stated on Google's page, check in Cloud Console [P](https://developers.google.com/workspace/tasks/auth) | Low: overlaps Rift lists | Later |
| Google Drive | Direct, incremental, **`drive.file` only** (files the user picks or Rift creates) | yes (not used) | `drive.file` non-sensitive; `drive.readonly` **restricted** + CASA [P](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) | Medium: "save this school form / receipt to Drive" | Later (first post-v1 Google add) |
| **Apple iCloud Calendar** | CalDAV + **app-specific password**; no OAuth; Rift polls (no push) | **no** (404) | Apple ID needs 2FA; one password unlocks more than calendar [S](https://www.onecal.io/blog/how-to-integrate-icloud-calendar-api-into-your-app) | **High in SG** (iOS 45.7% Jun 2026 [S](https://gs.statcounter.com/os-market-share/mobile/singapore)); low in India (~7% [S](https://gs.statcounter.com/os-market-share/mobile/india)) | **Soon**: show as "Coming soon"; build own CalDAV client after v1 |
| Google Classroom | Direct (Google) | yes: 62 tools [P](https://composio.dev/toolkits/google_classroom) | Students' school-managed accounts; admins control third-party access; guardians get **email summaries**, not Classroom access [S](https://support.google.com/edu/classroom/answer/6386354) | Covered by Gmail | Not a card |
| ClassDojo / Seesaw / MOE Parents Gateway | none | no (404) | ClassDojo API "isn't available yet" (early-access form) [P](https://www.classdojo.com/classdojo-api-mcp/); no public Seesaw or Parents Gateway API found | High need, no access | No; handle school mail and forwards |
| Swiggy / Instamart / Dineout | Swiggy's own MCP servers (Food, Instamart, Dineout; launched Jan 2026) | no | Ordering means `payment` (never in v1); Dineout booking would be `booking.create` | High in India | Later (after payments policy) [S](https://inc42.com/buzz/how-swiggy-is-using-ai-agents-to-take-commerce-beyond-its-app/) |
| Zepto, BigBasket, FairPrice, GrabFood | none official | no (404) | No public ordering API found | High | No |
| Uber / Grab | none for consumer ride booking found | no (404) | Partner-only historically [S](https://www.uber.com/newsroom/go-for-a-ride-with-our-api) | Medium | No |
| Spotify | Composio (needs own Spotify app) | yes: 84 tools [P](https://composio.dev/toolkits/spotify) | Extended quota only for organisations with **250k MAU**; dev mode limited to a handful of users [S](https://developer.spotify.com/documentation/web-api/concepts/quota-modes), [S](https://dev.to/leemartin/the-state-of-spotify-web-api-report-2025-4gh3) | Low | No |
| Banking / UPI | — | — | Payments out of v1 | — | No |

### The top 5 and why

| # | App | What Rift does with it (user-facing line) | Why it's in the top 5 |
|---|---|---|---|
| 1 | **Google Calendar** | "See your family's week, remind you before things, and add events you agree to." | The morning brief and reminders need it. Most parents in both markets use Android/Google. Not restricted. |
| 2 | **Gmail** | "Spot school notices, bills and bookings in your mail for your updates. Rift reads; it never sends without asking." | Most family logistics arrive by mail. It also covers Google Classroom guardian summaries. |
| 3 | **Outlook mail and calendar** | "Do the same for your Outlook or Hotmail mail and calendar." | Team judgement (no market data found): the main non-Google mail and calendar for working parents. It is the only non-Google way to give Rift a calendar in v1. |
| 4 | **Notion** | "Read and add to the pages you choose, like a family to-do or trip plan." | Where organised parents keep lists and plans. Zero build. The page picker keeps access narrow. |
| 5 | **Todoist** | "Add tasks and tell you what's due from your Todoist lists." | Team judgement: a widely used standalone to-do app; Composio offers managed OAuth. Zero build. |

Caveats:
- 4 and 5 are bets on reach for the price of a config row. If beta data (taps on "More apps", "Coming soon" requests) shows iCloud or Microsoft To Do ahead, swap them.
- **Order is personalised:**
  - Google sign-in → Google card first, pre-filled with that address.
  - Email sign-in with an `outlook.com` / `hotmail.com` / `live.com` / `msn.com` address → Outlook card first.

## 4. Recommended UI pattern for step 3

### 4.1 Layout (one screen, portal, mobile-first)

```
Step 3 of 4
Connect useful apps            (optional)
Rift works better when it can see your calendar and mail.
Pick any. You can add more later from WhatsApp or Connections.

[ Google ]  you@example.com
   ☑ Calendar — See your family's week, remind you, add events you agree to.
   ☑ Gmail    — Spot school notices, bills and bookings. Never sends without asking.
   [ Connect Google ]

[ Outlook ]  Mail and calendar — Same for your Outlook or Hotmail.   [ Connect ]
[ Notion ]   Read and add to pages you choose.                        [ Connect ]
[ Todoist ]  Add tasks and see what's due.                            [ Connect ]

More apps ›   (Microsoft To Do … · Apple iCloud Calendar — Coming soon)

[ Continue ]            Skip for now
```

- **Four cards, five apps.** Google is one card with two ticked lines, because ADR-0009 asks Calendar and Gmail as one incremental grant. Unticking a line drops that scope from the request.
- Each line is one plain sentence that says **what Rift reads and what it will do**, plus "never sends without asking" wherever a send exists (ADR-0010 matrix).
- **No banned words** (naming.md): never "OAuth", "integration", "connector", "token", "tool", "scope", "capability".
- **"Skip for now" sits next to Continue at the same size.** Continue becomes the primary button once one app is connected.
- **More apps** opens a sheet listing every catalog row with `status: available` and a search box. `soon` rows show **"Coming soon · Tell me when it's ready"**, which records interest. This is the demand signal for iCloud.
- **When `signup_gmail` is off** (≥80 Google accounts with Gmail, or verification/CASA not done), the Gmail line is **not shown**. Rift asks for Gmail later in chat. Calendar stays.

### 4.2 After a tap

1. **Pre-consent line**, shown on the card or as a one-line sheet before the redirect (Google requires an explanation before asking): "Google will ask you to allow Calendar and Gmail. Rift uses them only for the things listed here."
2. **Consent:**
   - Google: Rift's own flow (ADR-0009). Google sign-in users get an incremental grant (`include_granted_scopes=true`, `login_hint`). Email sign-in users get a full Google consent for the same scopes, which creates a new `connected_account`.
   - Composio apps: a Composio connect link from the toolhost, using Rift's own OAuth app for featured apps, opened in the same tab. The Composio `user_id` is the Rift user id (ADR-0019).
   - Every consent is bound to a single-use connect intent.
3. **Return:**
   - The card turns into "Connected · you@example.com" with a **label picker** (Personal / Work / Other).
   - Then "Add another account" (multi-account, DEC-16).
   - A short "Reading your calendar…" can start here (first-run read, ADR-0009 §9) so WhatsApp has something true to say.
4. **Partial grant** (Google's granular checkboxes, or a narrow Notion page selection):
   - Read the granted scopes from the token response and enable only the matching features.
   - The card shows "Calendar ✓ · Gmail not connected — you can add it when you want mail in your updates" (same matrix as onboarding-research.md §4.4).
   - Never re-prompt on this screen.
5. **Failure or cancel:** the card goes back to "Connect" with "Didn't connect. Try again or skip." The step never blocks.

### 4.3 How "Skip for now" works

- Moves to step 4 (WhatsApp) with nothing connected.
- Stores `onboarding.apps_step = skipped`, so the portal Home shows one quiet "Connect your calendar" card. That card is not a banner, not a nag and not a timer.
- Rift still works: reminders, lists, notes and questions.
- The first-run read falls back to "I'll ask a few questions instead" (onboarding-research.md S3).
- **Conflict to resolve:** onboarding-research.md calls Google sign-in/Calendar *required*, but step 3 is optional, so a user can finish with no calendar. See Open questions.

### 4.4 Offering apps again in WhatsApp

Rules come from Google's best practice and Rift's hard rules:

- **Only inside a reply to something the user asked.** Rift never messages first, so it never sends a "connect your apps" message out of the blue (ADR-0002, ADR-0015).
- **Only when the request needs that app:** the toolhost returns `needs_connection(connector_id, capability)`, and the agent turns it into one line plus a link.
- **At most once per task.** If the user ignores it, Rift answers as best it can without the app and does not ask again for that task.
- **The link is signed, single-use and short-lived** (10–15 min TTL, ADR-0015). It opens the same card on a one-card page, then returns to WhatsApp: "Done. Here's your week: …"
- Examples (naming.md §2.9 tone):
  - "To check school emails I need your Gmail. Tap to connect it (2 minutes): https://…"
  - "That list lives in Todoist. Want me to connect it? https://…"
  - "I can't see your iCloud calendar yet. That's coming soon. Want me to tell you when it's ready? Reply 1 for yes."
- The morning brief may carry **one footer line** ("Gmail not connected: tap to add school mail to this update"). It shows only if the user's own routine would use that app, at most once, and never again after a dismissal.
- **Settings → Connections** (portal S9) lists the same catalog. It is the only place with Remove and Reconnect.

### 4.5 Data model: a `connectors` catalog (proposal, needs an ADR-0019 amendment)

Adding an app should mean **one catalog row + the reviewed mapping file `packages/agent/policy/mappings/<toolkit>.ts`** (ADR-0010 rule 3). It should need no new policy code, UI code or capability. The portal step, the More apps sheet, Settings → Connections and the in-chat offer all render from this table.

```ts
// packages/connectors/catalog.ts (or a DB table seeded from it)
type Connector = {
  id: string;                    // "google_calendar", "gmail", "outlook", "notion", "todoist"
  name: string;                  // user-facing: "Google Calendar"
  provider: "direct" | "composio";
  providerKey: string;           // direct: "google"; composio: toolkit slug, e.g. "outlook"
  consentGroup?: string;         // "google": cards sharing one consent (Calendar + Gmail)
  oauthApp: "own" | "managed";   // ADR-0019 §4: own for all five featured apps
  scopes: string[];              // narrowest set; e.g. ["https://www.googleapis.com/auth/calendar.events"]
  capabilities: Capability[];    // ADR-0010 v1 vocabulary only
  pitch: string;                 // one-line card copy (what Rift does with it)
  consentText: string;           // pre-consent line (ADR-0019 follow-up "consent text per app")
  status: "available" | "soon" | "hidden";
  featuredRank?: number;         // 1..5 for step 3; absent = More apps only
  rankRules?: { ifSignInDomain?: string[]; boost: number }[];  // e.g. outlook.com → first
  markets?: ("SG" | "IN")[];     // absent = all
  featureFlag?: string;          // "signup_gmail"
  multiAccount: boolean;         // labels personal/work/other ↔ Composio aliases
  restricted?: boolean;          // true for Gmail: counts against the 100-account cap
};
```

The catalog's `capabilities` is for display and in-chat offers only. It is derived from, or CI-checked against, `mappings/<toolkit>.ts`, and the policy engine never reads it (ADR-0010 rule 1: descriptors are the only source).

Top-5 rows (capabilities use the ADR-0010 vocabulary as it stands; nothing new):

| id | provider | scopes (v1) | capabilities | status · rank |
|---|---|---|---|---|
| `google_calendar` | direct · group `google` | `calendar.events` | `calendar.read`, `calendar.write_own`, `calendar.write_family`, `calendar.invite` | available · 1 |
| `gmail` | direct · group `google` · flag `signup_gmail` · restricted | `gmail.readonly` (`gmail.send` added later, incrementally) | `mail.read` (later `email.send`, `draft.write`) | available · 2 |
| `outlook` | composio `outlook` · own Entra app | Graph mail + calendar read/write as the toolkit requires; trim to read + calendar write for v1 | `mail.read`, `calendar.read`, `calendar.write_own`, `calendar.invite` (later `email.send`, as for Gmail) | available · 3 |
| `notion` | composio `notion` · own OAuth app | user-picked pages | `apps.read`, `apps.write` | available · 4 |
| `todoist` | composio `todoist` · own OAuth app | default toolkit | `apps.read`, `apps.write` | available · 5 |
| `microsoft_todo` | composio | default | `apps.read`, `apps.write` | available |
| `icloud_calendar` | direct (future CalDAV) | — | `calendar.read`, `calendar.write_own` | soon · markets SG |
| `google_drive` | direct · group `google` | `drive.file` | `apps.read`, `apps.write` | soon |

User side: keep **`connected_account`** (exists in `packages/db`). Changes needed:

- Widen `account_provider` from `google` to a `connector_id` foreign key into the catalog.
- Add `composio_connected_account_id` for Composio rows. Composio holds the token, so `refresh_token_envelope` stays null.
- Keep `scopes` as **granted** scopes, which drives partial-grant features.
- `label` maps to the Composio alias.
- Add one `connector_interest(user_id, connector_id, at)` row for "Tell me when it's ready".

This is a data-model change, so it needs an ADR (AGENTS.md).

## Open questions and follow-ups

1. **Required or optional Google:** onboarding-research.md treats Google as required (the web sign-in path and the morning brief on day one). The decided flow makes step 3 optional and allows email sign-in. Decide whether a user can finish setup with no calendar at all. The recommendation is yes, with the Home card and in-chat offers.
2. **ADR-0009 wording:** it says Calendar + Gmail are asked "at step 2, after the AI plan". In the decided order this is step 3, and email sign-in users get a full rather than incremental grant. Update ADR-0009 in the PR that builds the step.
3. **ADR-0019 amendment:** add the `connectors` catalog, widen `connected_account`, and add the per-app consent text.
4. **Pre-launch tasks:**
   - Microsoft Entra app + publisher verification (Partner Program ID).
   - Rift-branded Notion and Todoist OAuth apps, or accept Composio-managed apps at lower allowances.
   - A mapping file for each of the 5 toolkits.
   - Check the Google Tasks and Calendar scope sensitivity in Cloud Console.
5. **Measure in beta:** connect rate per card, skip rate, partial-grant rate, "Coming soon" requests (iCloud), and in-chat offer → connect conversion. Use these to re-rank slots 4–5.
6. **iCloud design:** decide whether an app-specific password is acceptable at all. It unlocks more than the calendar, so storing it needs its own ADR. The alternative is a read-only iCloud public calendar link, which has privacy trade-offs.

## Sources

All accessed 2026-10-12.

- Rift: [ADR-0009](../adr/0009-google-integration.md) · [ADR-0010](../adr/0010-action-policy-and-approvals.md) · [ADR-0019](../adr/0019-app-connectors.md) · [competitors.md](competitors.md) · [onboarding-research.md](onboarding-research.md) · [naming.md](naming.md)
- Poke: [docs](https://poke.com/docs) [P] · [managing integrations](https://poke.com/docs/managing-integrations) [P]
- Town: [docs](https://town.com/docs) [P]
- Lindy: [integrations](https://docs.lindy.ai/integrations/overview) [P]
- Martin: [docs](https://docs.trymartin.com) [P]
- Instinct: [eesel review](https://www.eesel.ai/blog/instinct-ai-for-meeting-preparation) [S]
- OpenAI: [introducing apps in ChatGPT](https://openai.com/blog/introducing-apps-in-chatgpt) [S: search summary] · [help 11487775](https://help.openai.com/en/articles/11487775) [S: 403]
- Anthropic: [use connectors](https://support.claude.com/en/articles/11176164-use-connectors) [P] · [directory](https://support.claude.com/en/articles/11724452-browsing-and-connecting-to-tools-from-the-directory) [S]
- Google Gemini: [Workspace admin](https://knowledge.workspace.google.com/admin/gemini/turn-google-apps-in-gemini-on-or-off) [P] · [digitalcitizen guide](https://www.digitalcitizen.life/how-to-connect-apps-to-gemini-a-complete-setup-guide/) [S]
- Notion: [AI connectors help](https://www.notion.com/help/category/notion-ai-connectors) [S]
- Meta Muse: [postfa.st list](https://postfa.st/blog/meta-muse-connectors-list) [S] · [cryptobriefing](https://cryptobriefing.com/meta-muse-developer-connector-api-access/) [S]
- Google OAuth: [best practices](https://developers.google.com/identity/protocols/oauth2/resources/best-practices) [P] · [user cap](https://support.google.com/cloud/answer/15549945) [P] · [CASA](https://support.google.com/cloud/answer/13465431) [S] · [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) [P] · [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) [P] · [Tasks scopes](https://developers.google.com/workspace/tasks/auth) [P] · [Classroom guardian summaries](https://support.google.com/edu/classroom/answer/6386354) [S]
- CASA cost: [openwearables](https://openwearables.io/blog/google-casa-oauth-verification-health-apps) [S]
- UX: [NN/g mobile onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/) [P] · [Appcues priming](https://www.appcues.com/product-adoption-academy/mobile-app-onboarding-101/priming-users-to-grant-mobile-apps-permission) [S] · [UX Planet priming](https://uxplanet.org/why-permission-priming-is-good-ux-19c675754dbb) [S]
- Composio: [toolkits](https://composio.dev/toolkits) [P] · [outlook](https://composio.dev/toolkits/outlook) · [todoist](https://composio.dev/toolkits/todoist) · [notion](https://composio.dev/toolkits/notion) · [microsoft_todo](https://composio.dev/toolkits/microsoft_todo) · [google_classroom](https://composio.dev/toolkits/google_classroom) · [spotify](https://composio.dev/toolkits/spotify) [P]; seesaw, classdojo, uber, grab, swiggy, zepto, bigbasket, caldav, icloud returned 404
- Microsoft: [publisher verification](https://learn.microsoft.com/en-ca/entra/identity-platform/publisher-verification-overview) [S: search summary]
- Notion: [authorization](https://developers.notion.com/docs/authorization) [P]
- Apple iCloud CalDAV: [OneCal](https://www.onecal.io/blog/how-to-integrate-icloud-calendar-api-into-your-app) [S]
- Market share: [StatCounter SG](https://gs.statcounter.com/os-market-share/mobile/singapore) · [StatCounter IN](https://gs.statcounter.com/os-market-share/mobile/india) [S: search summary]
- School apps: [ClassDojo API/MCP](https://www.classdojo.com/classdojo-api-mcp/) [P]
- Food/grocery: [Inc42 on Swiggy MCP](https://inc42.com/buzz/how-swiggy-is-using-ai-agents-to-take-commerce-beyond-its-app/) [S]
- Spotify: [quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes) [S] · [dev.to report](https://dev.to/leemartin/the-state-of-spotify-web-api-report-2025-4gh3) [S]
- Uber: [API launch](https://www.uber.com/newsroom/go-for-a-ride-with-our-api) [S, 2015]
