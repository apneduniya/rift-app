# ADR-0019: Use Composio for third-party app connectors, called only from the toolhost; keep Google direct

- **Status:** Proposed
- **Date:** 2026-10-11
- **Deciders:** Adarsh (disclosure: Adarsh previously interned at Composio; the comparison below uses only the vendors' published pages)
- **Notion record:** resolves DEC-9 (Pipedream Connect vs Composio) for apps beyond Google; to be logged
- **Related:** ADR-0009 (Google direct), ADR-0010 (permissions), ADR-0016 (toolhost), RIFT-1/RIFT-3 (previous Pipedream token leak)

## Context

Rift needs apps beyond Google (Notion, Slack, Todoist, Outlook, Spotify, school apps…) without building each OAuth integration. The two candidates (pages read 2026-10-11):

| | **Composio** | **Pipedream Connect** |
|---|---|---|
| Catalogue | 1,500+ toolkits; MCP; custom tools | 3,000+ APIs; 10,000+ tools & triggers; MCP; proxy |
| Free tier | Hobby $0: 100k tool calls/mo, 50k trigger events/mo, unlimited connected accounts (own OAuth apps) — usable in production | Free = **development only**, max 10 external users |
| Paid entry | Pro **$29/mo** incl. $29 usage credit | Startup **$99/mo** annual ($150 monthly) |
| Usage price | $0.0003 / tool call after 100k; $0.003 / trigger event after 50k | **$2 / external user / mo** after 100 users; **$0.012 / credit** after 10k credits (1 credit per 30 s of compute for each action, MCP tool call, proxy request or trigger event) |
| Composio-/Pipedream-managed OAuth apps | Allowed; lower allowances (20k calls, 10k triggers, 1k connections free; then $0.0005 / call, $0.005 / trigger, $0.10 per extra connection) | "Pipedream's approved OAuth clients, or use your own" |
| Multiple accounts per app per user | Yes: multi-account mode, aliases (e.g. `work-gmail`), 2–10 per toolkit, explicit selection option | Yes for tools/MCP (`x-pd-account-id`); workflows use the most recent account only |
| Credential custody | Tokens encrypted (AES-256-GCM), redacted from API responses by default; **self-managed credentials** option (you pass tokens at execution; Composio never stores them); customer-managed KMS keys (Enterprise) | Encrypted at rest; credentials retrievable only for your own OAuth clients |
| Data handling | Zero Data Retention add-on on Pro ($0.0001 / call, $0.0005 / trigger) | "does not store API request payloads or response bodies" |
| Hosting / region | Composio Cloud (US, per our vendor research); VPC and self-hosted (Helm) on **Enterprise** | Pipedream cloud; static egress IPs on Business |
| Certifications | SOC 2 Type II, ISO 27001:2022; DPA on Pro | SOC 2 Type II, GDPR; HIPAA on Business |
| Company | Independent | **Acquired by Workday (closed 2025-12-04)**; enterprise HR/finance focus |
| Rift history | — | Previous build leaked the Pipedream project token into tenant containers (RIFT-1) and had an unauthenticated webhook (RIFT-3) — design faults, not vendor faults |

**Estimated monthly cost** (assumption: 40 connector tool calls per active user per day; Gmail/Calendar events handled by Rift directly, so few vendor triggers):

| Active users | Composio | Pipedream Connect |
|---|---|---|
| 100 | ~120k calls → Pro $29 (credit covers ~$6 overage) + ZDR ~$12 → **≈ $41** | $99 + 110k extra credits × $0.012 → **≈ $1,420** |
| 1,000 | ~1.2M calls → $29 + ~$330 + ZDR ~$120 → **≈ $480** | $99 + 900 users × $2 + ~1.19M credits × $0.012 → **≈ $16,000** before volume discounts |

Pipedream's per-credit pricing makes chatty agent workloads expensive unless a Business volume deal changes the rate; Composio's per-call price is ~40× lower at list price.

## Decision

1. **Composio** for third-party app connectors (everything except Google).
2. **Google stays direct** (ADR-0009): we already need our own verified OAuth app and CASA, Rift-side push + reconciliation, and full token custody for the core family features. Composio's **self-managed credentials** mode is an option later if we want its Gmail/Calendar tools while keeping our tokens.
3. **Only the toolhost calls Composio.** The Composio API key never enters a box, a browser VM or any user VM (the open-instinct anti-pattern). Each call is scoped to the user's Composio `user_id` = Rift user id; account choice via multi-account mode with aliases matching Rift's account labels (personal / work / client).
4. **Our own OAuth apps** for the few apps we feature (higher allowances, our branding, our verification); Composio-managed apps only for the long tail.
5. **Plan:** Hobby during build; **Pro + Zero Data Retention** before the first real user; move to Enterprise (customer-managed keys or VPC/self-hosted in ap-southeast-1) if data residency or a security review requires it.
6. **Permissions unchanged:** Composio tools go through ADR-0010 like any tool (read auto; writes to others ask first; never-list stays). Tool results are untrusted content (taint).
7. **Triggers:** use Composio triggers only for low-volume long-tail apps; high-volume events stay in Rift's own push/polling to control cost.

## Consequences

- Positive: hundreds of apps without building OAuth; cheapest at our usage; multi-account matches Rift's labelled accounts; vendor not owned by an enterprise-HR acquirer.
- Negative: tokens for non-Google apps are held by a US-hosted vendor unless we pay for Enterprise; ZDR is an add-on; dependency on Composio's catalogue quality.
- Follow-ups: DPA acceptance; ZDR on; key in Secrets Manager scoped to the toolhost role; disclose Composio as a sub-processor in the privacy notice; consent text per connected app.

## Validation

- Monthly cost per active user for connectors < $0.50.
- No Composio key or token in any box, browser VM, log or trace (canary test).


## As built (feat/onboarding, 2026-10-12)

- **Composio now also covers Google Calendar and Gmail** for v1 (Adarsh, 2026-10-12); Rift's own Google OAuth is sign-in only (ADR-0009 as built). The portal's step 3 offers Google Calendar, Gmail, Outlook, Notion and Todoist (Apple Calendar "coming soon") from a data-driven catalog (`apps/web/lib/apps.ts`).
- The portal uses `@composio/core` server-side only: Composio's user id is the Rift user id; `connectedAccounts.link(userId, authConfigId, { callbackUrl })` returns Composio's hosted sign-in URL; the callback trusts only a signed cookie naming the connection it started and reads its status from Composio for that user. `app.connected_accounts` gains provider `composio`, `toolkit` and `external_account_id`; `refresh_token_envelope` stays null for these rows (a check constraint enforces it). Each card shows Composio's live status (connected / needs reconnecting), refreshed when the page loads.
- **Auth configs per environment:** `COMPOSIO_AUTH_CONFIG_<TOOLKIT>` (e.g. `…_GMAIL`, `…_GOOGLECALENDAR`). **Composio-managed auth is for dev and staging only** — its consent screen shows Composio. Production uses Rift's own OAuth apps (for Google, Rift's verified app) as custom auth configs so the consent screen says "Rift"; with `RIFT_ENV=production` a missing auth config is an error, never a managed fallback. `COMPOSIO_API_KEY` comes from the environment only (in local development, the gitignored `.dev/env.sh`) and is never sent to the browser, printed or committed. Without a key (or with `RIFT_DEV_FAKE_APPS=1`) development records a fake connection.

## As built: connecting from chat (2026-10-12)

- **The agent offers the link.** When a needed app isn't connected, `calendar_events`/`mail_recent` tell the model to call `app_connect_link`, which returns a one-tap link it sends in the chat. If the person asked for something that needs the app, the link goes straight away; otherwise Rift offers first. Private chats only; never in groups or routine runs.
- **The link.**
  - It is `PUBLIC_URL/c/<token>`: HMAC-signed with `CONNECT_LINK_KEY`, shared by the toolhost and the portal. It is bound to the user, the app and the chat, and valid for 30 minutes.
  - The return leg accepts it for 30 minutes more.
  - It stands in for a portal session, so no sign-in is needed in WhatsApp's in-app browser.
  - It is not single-use. Using it again only restarts the same user's connection.
  - **It connects only for the person it was made for (OT-011, 2026-11-10).** A link can be forwarded, and whoever signs in on Composio's page has their account recorded under the user the link names. So opening it starts nothing (WhatsApp's link preview opens it too): `/c/<token>` redirects to `/c/<token>/confirm`, which says "This connects your Google Calendar to Priya's Otie, on the WhatsApp number ending 42" (first name and last two digits only) and asks anyone it isn't meant for to close the page. Its Continue is a Server Action (a same-origin POST) that checks the link again and starts the sign-in. The button stays disabled until the page hydrates: a native form post would turn the redirect to Composio into one `form-action 'self'` blocks. Someone signed in to the portal as a different person is sent to `/connected?state=not-yours` from the page and the action. Signed out is fine, because the link is usually opened without a portal session.
  - Left open: the Composio sign-in URL itself is a bearer link too. A link owner who presses Continue and forwards that URL bypasses the confirm page. Binding the return leg to the browser that pressed Continue needs a cookie, which in-app browsers can lose across Google's redirects; not done until it is tested on phones.
- **The flow.**
  - `/c/<token>` goes to the confirm page, and Continue to Composio's hosted sign-in. `/c/<token>/done` takes the user's live Composio account for that toolkit, records it, and queues "✅ Google Calendar is connected." in the chat the link came from (idempotent per account). It then adds an inbound note "[connected: Google Calendar]" to that private chat (`app_private.note_app_connected`, which only the chat's owner can call), and the portal enqueues a turn on the worker's queue (DBOSClient, as the gateway does). Rift then finishes what the person asked, e.g. "what's on my calendar?", without being asked again.
  - The person then lands on `/connected`, which has a "Back to WhatsApp" button.
  - No cookies are used, because in-app browsers can lose them across Google's redirects. Query parameters are never trusted.

- **Reconnecting an AI plan.**
  - When a turn fails with `auth_required`, the worker marks the plan `signed_out` and replies in the person's private chat with a link whose app is `"plan"`. In a group it asks them to message privately instead.
  - Later messages get the same kind of link from the gateway's setup script, instead of the sign-up link.
  - `/c/<token>` for `"plan"` opens `/reconnect/<token>`. That page runs the onboarding sign-in rows (`PlanConnect`) through Server Actions bound to the token. The token is accepted for 15 minutes past expiry, because sign-in can take up to 10 minutes.
  - The reconnect page names whose Otie it is in the same way, and it and its Server Actions refuse someone signed in to the portal as another person (OT-011). Its sign-in buttons are already the confirm step: nothing starts until one is pressed.
  - On success Rift says "✅ Claude is reconnected. I'm back.", adds a `[connected: Claude]` note and enqueues a turn, so whatever arrived while it was signed out gets answered.

## As built: accounts, Microsoft and writes (feat/connectors-rw, 2026-10-17)

Locked on 16 Oct (MVP scope, Part 5 decision 4): Google and Microsoft from day one; mail read and send, calendars read and write, Teams meetings and messages; several accounts per person; per account, what the family sees.

- **Several accounts per person.**
  - One account is an address; it has one `connected_accounts` row per toolkit (Gmail and Google Calendar; Outlook and Teams).
  - The existing `email` column is the account's **label**. It is filled once from the app's own read-only profile action and never silently replaced. Microsoft profiles are asked only for `mail` and `userPrincipalName`, because they otherwise return birthday, phone and street address.
  - Until the address is known, the label is a stand-in such as "Outlook account 1a2b".
  - The toolhost fills a missing label when it lists accounts. The portal also runs the same read-only profile action when a connection is made, so the confirmation and the Connections page show the address. This is a narrow exception to decision 3 (only the toolhost runs actions): only the address is read from the result, and nothing is logged.
  - The model sees labels only, from `app_accounts` or any read result. Tools take an optional `account`; the toolhost maps label to Composio connection, newest first. Composio ids and tokens never reach the model.
  - **Reads** cover every account and name each item's `account`. One failing account doesn't fail the read; it is listed under `not_read`.
  - **Writes** use the named account, or the only one. With several and none named, the tool asks the model to pick the account the item came from, or to ask the user.
  - Connecting another account uses Composio's `allowMultiple`. Chat links carry `another: true` in the signed claims, so `/c/<token>` doesn't short-circuit to the connected account and `/done` only accepts a connection Rift doesn't have yet.
  - A **reconnect** is a fresh connection for the same address; once labelled, it retires (deletes at Composio and here) the older connection for that address and app. Composio's `refresh` is deprecated.
- **Sharing choice** per account: `sharing` = `family_items` | `busy_free`. The default is `busy_free`, the more private choice. It is set for every app on an address, and a new connection for a known address takes that address's choice.
  - **Enforced by Family Week** (ADR-0022, 2026-10-18): a busy/free account's events are stored without title or place, and titles are shown only while the account's current choice is `family_items`.
- **Read tools** (untrusted output, fenced, taints the run):
  - `calendar_events`: Google and Outlook merged in time order, with `event_id`. Teams meetings are Outlook events flagged `teams_meeting`, because Graph has no "list my Teams meetings": `MICROSOFT_TEAMS_LIST_ONLINE_MEETINGS` needs an id filter.
  - `mail_recent`: Gmail and Outlook, newest first. Graph can't combine `$search` with a date filter, so Outlook searches alone and the window is applied in code.
  - `teams_chats`: recent chats with `chat_id`.
  - `app_accounts`: addresses, apps and sharing. Its output is not untrusted.
- **Write tools, through the action policy (ADR-0010):**

  | Tool | Capability | Default |
  |---|---|---|
  | `calendar_add_event` (no guests) | `calendar.write_own` | done, then told |
  | `calendar_add_event` with `invite` | `calendar.invite` (recipients = guests) | card |
  | `calendar_move_event`, `calendar_delete_event` | `calendar.write_own`, or `calendar.invite` if anyone else is on the event | done, or card |
  | `mail_draft` | `draft.write` | done |
  | `mail_send` | `email.send` | card, every time for now |
  | `teams_send_message` | `apps.send` (recipients = chat members) | card |

  - Who is on an existing event, or in a Teams chat, is **looked up by code** in the tool's `prepare` step before the decision. It is never taken from the model.
  - A tool can carry a **stricter descriptor** chosen from the prepared arguments (`calendar.write_own` → `calendar.invite`). The registry refuses a stricter descriptor that is looser, and refuses an outward tool without an approval card.
- **Approval cards (the minimal ADR-0010 §4 round trip).**
  - When the decision is *ask* in a private, interactive turn, the toolhost creates an `approval_requests` row and queues the card in the chat. The row holds the hash of the exact prepared action, plus the model's input to prepare again. The card text is rendered by code: account, recipients, subject and body, or the event and its guests, with choices 1 Yes / 2 No.
  - An identical open card is reused, not duplicated.
  - When the user answers in a later turn, the model calls `approval_answer`. Code then checks all of the following:
    - the answer is the verified user's own words, not a reaction, a forward or an edit;
    - it is an explicit yes: "yes", "1", "go ahead", "send it"… ("ok" and 👍 are not);
    - the card is the newest open card in that chat, and wasn't sent this same turn;
    - the card is the last thing Rift asked in the chat. Reactions, and plain words sent in the card's own turn, don't count. If Rift asked anything since (say, a numbered "which day?"), a "1" or "yes" may be about that, so `approval_answer` shows the card again and waits;
    - the action, prepared again, still has the card's hash (if the event's guests changed, a fresh card is needed).
  - Then the policy runs again with a once-grant for that hash: `settle_approval`, then an `action_executions` row keyed `approval:<id>` before calling the app, the call itself, then the evidence (the provider's id only) and `finish_approval`. A second yes or a retry can't act twice. "No" declines the card.
  - Cards live 24 h (§2 "once"). Never in groups or routine runs: those keep the old "needs the user's OK" message, and routine drafts stay a follow-up.
- **Toolkit versions** (pinned in `@rift/core` `APP_TOOLKITS`, shared by the toolhost and the portal):

  | Toolkit | Version |
  |---|---|
  | `googlecalendar` | `20261010_00` |
  | `gmail` | `20261010_00` |
  | `outlook` | `20261014_00` |
  | `microsoft_teams` | `20261014_00` |

  Action slugs and arguments were checked against Composio's API at those versions on 2026-10-17:
  - Google Calendar: `GOOGLECALENDAR_EVENTS_LIST`, `_EVENTS_GET`, `_CREATE_EVENT`, `_PATCH_EVENT`, `_DELETE_EVENT`, `_GET_CURRENT_USER`.
  - Gmail: `GMAIL_FETCH_EMAILS`, `_CREATE_EMAIL_DRAFT`, `_SEND_EMAIL`, `_GET_PROFILE`.
  - Outlook: `OUTLOOK_GET_CALENDAR_VIEW`, `_GET_EVENT`, `_CALENDAR_CREATE_EVENT`, `_UPDATE_CALENDAR_EVENT`, `_DELETE_CALENDAR_EVENT`, `_LIST_MESSAGES`, `_CREATE_DRAFT`, `_SEND_EMAIL`, `_GET_PROFILE`.
  - Teams: `MICROSOFT_TEAMS_CHATS_GET_ALL_CHATS`, `_GET_CHAT`, `_TEAMS_POST_CHAT_MESSAGE`, `_GET_MY_PROFILE`.

  Checked the same way on 2026-10-18 for owner colours (ADR-0022): `GOOGLECALENDAR_COLORS_GET` (no arguments; `event` palette), `GOOGLECALENDAR_PATCH_EVENT` with `color_id` and `send_updates`; `OUTLOOK_GET_MASTER_CATEGORIES`, `OUTLOOK_CREATE_MASTER_CATEGORY` (`display_name`, `color` preset0–24), `OUTLOOK_UPDATE_MASTER_CATEGORY` (`category_id`, `color`), `OUTLOOK_GET_EVENT` and `OUTLOOK_UPDATE_CALENDAR_EVENT` with `categories` (replaces the list). Not run live.

  Read-only live runs passed for the Google profile and event reads. No Microsoft account was connected to the dev key, so the Outlook and Teams actions are schema-checked only.
- **Connections page data** (`apps/web/lib/connections.ts`; no UI in this change):
  - accounts by address, with apps, worst status and sharing;
  - set sharing;
  - remove: deletes each connection at Composio, then our rows; a connection Composio couldn't delete stays listed;
  - reconnect: `/api/apps/connect?app=…&another=1`.
  - Deleting what Rift already read from a removed account (flow E7): see "Connections and Approvals pages" below.
- **Teams** can be connected from chat (`app_connect_link` `teams`). It stays hidden in the portal catalog until the accounts step lists it.

## As built: Connections and Approvals pages (feat/approvals-summary, 2026-10-18)

- **`/connections`** (flow E7, MVP scope Part 6 C): each address with its apps, status, what the family sees, Reconnect, and Remove → a confirm screen (`/connections/remove`) that says what happens. Removing deletes the connections at Composio and our rows, calls `forgetAccountData`, and queues "Removed …. I stopped reading it and deleted what I read from it." in the person's chat. Connecting or reconnecting from the page returns there (the accounts step while signing up).
- **Removing an account, stored data:** the only copy Otie keeps per account is Family Week's (ADR-0022): `week_items`, `week_sources`, `week_otie_events` and `week_suppressed` rows for that address. `app_private.week_forget_account` deletes them for the current user in the same transaction as the removal (handovers go by cascade, `account.data_deleted` is audited), and `week_account_item_count` gives the confirm screen its number. Mail and calendars are otherwise read live; memory facts keep their source message, not the account. Anything new stored per account must be added to both functions.
- **AI plan:** the plans a person's turns can use (own, or shared by a parent), with "share with my family" on their own plan for the admin and co-admin (ADR-0005, ADR-0021; the `ai_plans_sharing` trigger enforces it too). How much of the plan is left (flow E4) is not shown: the CLIs report rate-limit windows to the agent driver (`RateLimits`), but nothing stores them yet. *Follow-up:* persist the last `rate_limits` event per plan from the box, then show it here and send the 85% / limit-reached messages.
- **`/approvals` answers and Home's Undo run in the toolhost** (`POST /portal`, ADR-0010 as built 2026-10-18): the portal still never runs app actions. For local development, `TOOLHOST_DEV_FAKE_APPS=1` (never in production) lets actions on the portal's fake-connected accounts succeed without sending. `TOOLHOST_DEV_FIXTURE_MAILS` (a JSON file of extra fictional mails, read on every call) adds mails to that fake Gmail for a test run, such as an injection attempt (live run 2).

## References

- [Composio pricing](https://composio.dev/pricing) · [Composio security](https://docs.composio.dev/docs/security/overview) · [Token custody](https://docs.composio.dev/docs/security/token-custody) · [Multiple accounts](https://docs.composio.dev/docs/managing-multiple-connected-accounts) · [Toolkit versioning](https://docs.composio.dev/docs/toolkit-versioning)
- Toolkits used (actions and arguments checked through Composio's v3 API, `GET /api/v3/tools/{slug}?version=…`): [Gmail](https://docs.composio.dev/toolkits/gmail) · [Google Calendar](https://docs.composio.dev/toolkits/googlecalendar) · [Outlook](https://docs.composio.dev/toolkits/outlook) · [Microsoft Teams](https://docs.composio.dev/toolkits/microsoft_teams)
- [Pipedream pricing](https://pipedream.com/pricing) · [Connect overview](https://pipedream.com/docs/connect) · [Connected accounts](https://pipedream.com/docs/connect/managed-auth/users) · [MCP for developers](https://pipedream.com/docs/connect/mcp/developers)
- [Workday–Pipedream announcement](https://newsroom.workday.com/2025-11-19-Workday-Signs-Definitive-Agreement-to-Acquire-Pipedream) (deal closed 2025-12-04 per Pipedream's announcement)
- [vault-import-research.md](../research/vault-import-research.md) (vendor region notes)
