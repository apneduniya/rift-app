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
  - It is not single-use. Opening it again only restarts the same user's connection.
- **The flow.**
  - `/c/<token>` goes to Composio's hosted sign-in. `/c/<token>/done` takes the user's live Composio account for that toolkit, records it, and queues "✅ Google Calendar is connected." in the chat the link came from (idempotent per account). It then adds an inbound note "[connected: Google Calendar]" to that private chat (`app_private.note_app_connected`, which only the chat's owner can call), and the portal enqueues a turn on the worker's queue (DBOSClient, as the gateway does). Rift then finishes what the person asked, e.g. "what's on my calendar?", without being asked again.
  - The person then lands on `/connected`, which has a "Back to WhatsApp" button.
  - No cookies are used, because in-app browsers can lose them across Google's redirects. Query parameters are never trusted.

- **Reconnecting an AI plan.**
  - When a turn fails with `auth_required`, the worker marks the plan `signed_out` and replies in the person's private chat with a link whose app is `"plan"`. In a group it asks them to message privately instead.
  - Later messages get the same kind of link from the gateway's setup script, instead of the sign-up link.
  - `/c/<token>` for `"plan"` opens `/reconnect/<token>`. That page runs the onboarding sign-in rows (`PlanConnect`) through Server Actions bound to the token. The token is accepted for 15 minutes past expiry, because sign-in can take up to 10 minutes.
  - On success Rift says "✅ Claude is reconnected. I'm back.", adds a `[connected: Claude]` note and enqueues a turn, so whatever arrived while it was signed out gets answered.

## References

- [Composio pricing](https://composio.dev/pricing) · [Composio security](https://docs.composio.dev/docs/security/overview) · [Token custody](https://docs.composio.dev/docs/security/token-custody) · [Multiple accounts](https://docs.composio.dev/docs/authentication/managing-multiple-connected-accounts)
- [Pipedream pricing](https://pipedream.com/pricing) · [Connect overview](https://pipedream.com/docs/connect) · [Connected accounts](https://pipedream.com/docs/connect/managed-auth/users) · [MCP for developers](https://pipedream.com/docs/connect/mcp/developers)
- [Workday–Pipedream announcement](https://newsroom.workday.com/2025-11-19-Workday-Signs-Definitive-Agreement-to-Acquire-Pipedream) (deal closed 2025-12-04 per Pipedream's announcement)
- [vault-import-research.md](../research/vault-import-research.md) (vendor region notes)
