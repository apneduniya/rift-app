# Platform constraints (verified 2026-10-11)

> Status: Current · Researched 2026-10-11 by a research agent from primary sources · Nothing here is legal advice. Recheck before relying on any number.

> **Research input, not a decision.** Recommendations below informed the ADRs; where they differ, the ADRs decide. In particular: the channel choice (Baileys on a Rift-owned number for the closed beta, despite §3's judgement) is [ADR-0002](../adr/0002-messaging-channel.md), accepted technically with founders' sign-off pending; model access is [ADR-0005](../adr/0005-model-access-and-routing.md); Google plan is [ADR-0009](../adr/0009-google-integration.md).

Scope: Rift is a multi-tenant, proactive personal AI agent. It runs on WhatsApp, has a Next.js web portal, connects to Gmail and Google Calendar (several Google accounts per user), and sends scheduled proactive messages, voice notes and approval-before-send drafts. It is hosted on AWS ap-southeast-1, with a closed beta of about 50 users in Singapore and India.

Method: I read primary sources wherever possible: vendor docs, terms, statutes and the npm registry. Where I had to rely on a secondary source, it is labelled **[secondary]**. Where I could not verify something, it is labelled **[unverified]** or **[unknown]**. Every source was accessed on **2026-10-11** unless noted otherwise. Nothing here is legal advice.

---

## 0. Decision-critical summary

1. **WhatsApp Cloud API does not permit a general-purpose AI assistant for SG or IN users.** Section 4.7 of the Meta Terms for WhatsApp Business Platform (effective 2026-09-23) bars "AI Providers" from offering general-purpose AI assistants as the *primary* functionality. The only exceptions are the countries Meta lists, which today means the EEA and Brazil. Rift as described fits that definition squarely, and Meta decides in its "sole discretion".
2. **Since 2026-10-01, every WhatsApp reply costs money.** Service (free-form) messages are billed per message, with 1,000 free per business number per month. A payment method must be on file. Proactive messages sent outside the 24-hour window must use pre-approved templates, which are billed per delivered message.
3. **A new WhatsApp route is in beta: "3P Agents".** The Agent Terms are dated 2026-08-25. A user connects up to 5 third-party agents via an API key, and the chats are not end-to-end encrypted. Rollout is limited and I found no developer docs, so country availability and proactive-messaging ability are [unknown].
4. **Unofficial linked-device libraries (Baileys/whatsmeow) breach the WhatsApp ToS.** The ToS forbids "non-personal use … unless otherwise authorized", "auto-messaging", and access "through automated or other means … in unauthorized manners". WhatsApp's Help Center says unofficial apps can lead to temporary or permanent bans.
5. **Gmail: `gmail.readonly` and `gmail.modify` are RESTRICTED; `gmail.send` is SENSITIVE.** Restricted scopes require OAuth verification plus an annual CASA security assessment (AL1/AL2) by an approved lab.
6. **Google's unverified-app cap is 100 users for the lifetime of the project and cannot be reset.** "Testing" status allows up to 100 test users, but their authorizations and refresh tokens expire after 7 days. Testing is therefore unusable for a proactive agent beyond a short demo.
7. **A user's Claude Pro/Max subscription cannot power Rift.** Third-party products and the Agent SDK must use API keys. A user's ChatGPT plan inside a hosted or paid app is waitlist-only ("Sign in with ChatGPT"). Rift must pay for inference itself.
8. **Claude API:** Opus 5.5 costs $4/$20 per MTok and Sonnet 5.5 $2/$10 per MTok. Cache reads are $0.20 and $0.10 per MTok respectively. The cacheable minimum is 512 tokens. First-party `inference_geo` offers only `us` (1.1×) or `global`; there is no SG or IN pinning.
9. **India DPDP:** a "child" is anyone under 18. Processing a child's data needs verifiable parental consent, and tracking or behavioural monitoring of children is banned. A breach must be reported to the Board within 72 hours. Substantive obligations apply from about 2027-05-13.
10. **Singapore PDPA:** a breach must be assessed within 30 days. If notifiable, the PDPC must be told within 3 calendar days, and 500 or more affected individuals counts as notifiable. Under-13s need parental consent.
11. **Next.js:** 16.4.0 is the current stable release, with React 19.3.0. `proxy.ts` replaces `middleware.ts`. Cache Components (`"use cache"`) is recommended for all apps and becomes the default in Next 17. Bundled docs and a managed `AGENTS.md` are provided for AI coding agents.

---

## 1. Next.js

### Facts
- **Current stable version is `16.4.0`** (`latest` dist-tag on npm). `canary` is `16.5.0-canary.8`, published 2026-10-10. React `latest` is `19.3.0`.
- **Next.js 16.4** (blog post, 2026-10-06):
  - Cache Components is "the best choice for every Next.js app".
  - `create-next-app` now enables Cache Components by default.
  - Cache Components "will become the default in Next.js 17".
  - Ships React 19.3.
  - Adds `next upgrade --agent`, which gives agents version-specific upgrade guidance, plus dedicated Skills for migrating to Cache Components.
- **Next.js 16** (initial major release):
  - Turbopack is stable and the default bundler for dev and build. To opt out, run `next build --webpack`.
  - `proxy.ts` replaces `middleware.ts`. Rename both the file and the exported function to `proxy`.
  - `proxy.ts` runs on the Node.js runtime. `middleware.ts` is deprecated and kept only for Edge use.
  - The `experimental.dynamicIO` flag became `cacheComponents`.
  - `revalidateTag(tag, profile)` is used for stale-while-revalidate; `updateTag(tag)` gives read-your-writes inside Server Actions.
  - **[secondary]:** Next 16 requires Node ≥ 20.9 and TS ≥ 5.1, and synchronous `params`/`cookies()`/`headers()` were removed.
- **Caching model.** The `cacheComponents` doc reads: "Data fetching is dynamic by default, and you choose what to cache at the page, component, or function level."
  - Enable it with `cacheComponents: true` **together with** `partialPrefetching: true`. Leaving `partialPrefetching` unset logs a warning.
  - Cache Components requires the Node.js runtime.
  - The APIs are `"use cache"`, `cacheLife()`, `cacheTag()` and `"use cache: remote"`. The last uses a custom `cacheHandlers` backend so the cache can be shared across instances.
- **Auth guidance** (official Authentication guide):
  - It recommends using an auth library. Those listed are Auth0, Better Auth, Clerk, Descope, Kinde, Logto, NextAuth.js, Ory, Stack Auth, Supabase and Stytch.
  - It recommends Server Actions for auth forms.
  - It recommends session libraries such as `iron-session` or `jose`, with sessions stored in cookies.
  - Authorization should be centralised in a **Data Access Layer (DAL)** that uses `server-only`.
  - The proxy should do **optimistic checks only**: "it's important to only read the session from the cookie … and avoid database checks", because the proxy runs on every route, including prefetches.
  - The Data Security guide also recommends a DAL, `import 'server-only'`, and the React Taint APIs via `experimental.taint`.
- **Deploying** (docs v16.4.0):
  - **Self-hosting options.** A Node.js server or a Docker container supports *all* features. A static export is "Limited".
  - **Adapters.** Platform adapters vary in feature support, and the "Verified adapters" (Vercel, Bun) run the full test suite. **AWS Amplify Hosting is listed under "Other Platforms … not built on the public Adapter API and are not verified."** SST appears as a Docker deploy template.
  - **Multi-instance self-hosting.** The default cache is in-memory and not shared between instances, so use `'use cache: remote'` with a custom handler (for example Redis). Set the same `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (base64 AES key of 16, 24 or 32 bytes) on every instance, and set a `deploymentId` for version-skew protection during rolling deploys.
- **AI-agent guidance** (`/docs/app/guides/ai-agents`):
  - From 16.2, version-matched docs ship in `node_modules/next/dist/docs/`.
  - From 16.3, `create-next-app` and `next dev` (when an agent is detected) create or upsert a managed block in `AGENTS.md` (and in `CLAUDE.md` via `@AGENTS.md`). The block says: "This version has breaking changes … Read the relevant guide in `node_modules/next/dist/docs/` … before writing any code."
  - You can disable this with `agentRules: false`.
  - The docs are also available as `.md` at any docs URL and through `/docs/llms.txt`.

### Implication for Rift
- Start on Next 16.4 with Cache Components enabled. Treat all per-user data (inbox summaries, approvals) as dynamic and do not `"use cache"` anything tenant-scoped unless the cache key includes the tenant.
- Use `proxy.ts` only for optimistic cookie checks. Enforce authorization in a DAL, and re-check it inside every Server Action, because Server Actions are public endpoints.
- On AWS ap-southeast-1, run Docker or Node on ECS/Fargate (or similar). That is the path with full feature support. Amplify is unverified. If you run more than one instance, add a shared cache handler, a fixed Server Actions key and a `deploymentId`.
- Keep the generated `AGENTS.md`/`CLAUDE.md` block; it is useful for coding agents working on the repo.

### Sources (accessed 2026-10-11)
- npm registry: https://registry.npmjs.org/next , https://registry.npmjs.org/react
- https://nextjs.org/blog/next-16-4
- https://nextjs.org/blog/next-16
- https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents
- https://nextjs.org/docs/app/guides/authentication
- https://nextjs.org/docs/app/guides/data-security
- https://nextjs.org/docs/app/getting-started/deploying
- https://nextjs.org/docs/app/guides/self-hosting
- https://nextjs.org/docs/app/api-reference/config/next-config-js/adapterPath
- https://nextjs.org/docs/app/guides/ai-agents
- [secondary] https://hashbyt.mom/blog/next-js-16-new-features (Node/TS minimums)

---

## 2. WhatsApp Business Platform (Cloud API)

### 2a. AI-provider policy (most important)
- **Text currently in force:** Meta Terms for WhatsApp Business Platform, section 4.7 "AI Providers", "Last Updated: September 23, 2026":

  > "Providers and developers of artificial intelligence or machine learning technologies, including but not limited to large language models, generative artificial intelligence platforms, general-purpose artificial intelligence assistants, or similar technologies as determined by Meta in its sole discretion ("AI Providers"), are strictly prohibited from accessing or using the WhatsApp Business Platform, whether directly or indirectly, for the purposes of providing, delivering, offering, selling, or otherwise making available such technologies when such technologies are the primary (rather than incidental or ancillary) functionality being made available for use, as determined by Meta in its sole discretion; provided, however, that such technologies may be made available to businesses in certain countries as set forth here. Notwithstanding the foregoing, you may retain an AI Provider as your Solution Provider."

  I quoted this from the official preview page via search extraction. The live preview URL returned an error to direct fetch, and two independent secondary sources (mesej.io, setscale.io) confirm the same wording.
- **Previous version** (WhatsApp Business Solution Terms, last modified 2026-03-06): identical prohibition, but the carve-out was explicit: "may be made available to WhatsApp users who have registered phone numbers with a European Economic Area or Brazil country code."
  - The same clause bans using Business Solution Data "to create, develop, train, or improve any … AI Models". The one exception is fine-tuning a model "for your exclusive use".
  - **[secondary]:** the 2026-09-23 version keeps the data clause, renamed to "WhatsApp Business Platform Data".
- **Effective dates.** Meta's AI-provider pricing page (updated 2026-05-21) says that from 2026-01-15, AI Providers "are only permitted to offer general-purpose AI assistants on the WhatsApp Business Platform where Meta is legally required to permit this use case".
  - That page also lists the markets where AI Providers were *charged* per non-template message. Brazil (+55) has been charged since 2026-03-11. Italy and a list of EEA countries were charged until 2026-05-12.
  - **Singapore (+65) and India (+91) appear on neither the carve-out nor the charging list.**
- **What is still allowed.** A business may use AI to serve *its own* customers, and may hire an AI provider as its Solution Provider. Meta told TechCrunch that the policy "doesn't affect businesses that are using AI to serve customers on WhatsApp" (TechCrunch, 2025-10-18, updated 2026-01-15).

### 2b. Customer service window, templates, pricing
- **Customer service window (CSW).** "When a WhatsApp user messages you or calls you, a 24-hour timer called a customer service window starts. If the user messages or calls you again before the timer expires, the timer resets to 24 hours."
  - Outside the window, "you can only send pre-approved template messages".
  - "you can only send messages to WhatsApp users who have opted in".
- **Template categories:** Marketing, Utility and Authentication. "Template messages are the only message type that can be sent outside of a customer service window."
- **Per-message pricing since 2025-07-01.** Meta charges per delivered message, and rates depend on the template category and the recipient's country code.
- **Changes effective 2026-10-01** (pricing page, updated 2026-08-05):
  - **Service messages** (non-template messages inside the CSW) are now charged per message, at the same rate as utility/authentication in each market.
  - **Free tier:** "every business phone number will receive 1,000 free service messages" per month. Unused messages do not roll over. **[secondary]:** service messages have no volume tiers.
  - **Utility templates sent inside the CSW are now charged.** They had been free since 2025-07-01.
  - **[secondary]:** Meta stops delivering service messages for businesses with no payment method on file by 2026-09-30.
  - **Free entry point window:** all messages remain free for 72 hours when the conversation starts from a click-to-WhatsApp ad or a Facebook CTA.
  - **Pricing calendar:** Meta changes prices only on the 1st of a quarter. Rate-card updates get 1 month's notice and pricing-model changes get 6 months'.
  - **Meta Business Agent** (Meta's own AI): billed per token since 2026-08-01. **[secondary]:** $2.00 per 1M tokens globally.
- **SG/IN specifics:**
  - Singapore became a standalone market for utility/authentication rates on 2026-07-01, and SGD billing was added on 2026-04-01.
  - India supports INR billing, and WABAs must migrate to INR by 2026-12-31.
  - **I did not read the actual SG or IN per-message rates from Meta's rate card** [unverified]. Download the CSV/PDF rate card from the pricing page before modelling costs.

### 2c. Interactive messages, media, voice
- **Reply buttons:** up to 3 buttons. Body text up to 1,024 characters, button label up to 20 characters, button ID up to 256 characters, footer up to 60 characters.
- **Other service-message types:** list messages, CTA URL buttons, Flows, location request, voice-call request, reactions, and more. Limits for lists and Flows: [not read].
- **Audio:**
  - Formats: AAC, AMR, MP3, M4A and OGG. OGG must use the "OPUS codecs only … mono input only".
  - Maximum size 16 MB. Images max 5 MB; documents max 100 MB.
  - Incoming media IDs from webhooks expire after **7 days**. Uploaded media IDs persist for **30 days**. Media download URLs expire after **5 minutes**.
- **Message quality:** rated over the "past seven days", based on blocks, reports, mutes and archives. Meta advises: "Avoid sending too many messages per day."

### 2d. Groups API
- **Status:** "now open to all businesses with an Official Business Account (OBA)" (page updated 2026-06-16).
- **Limits:**
  - **Max 8 participants.**
  - 10,000 groups per business number.
  - 1 Cloud API business per group.
  - Participants join by invite link; a business cannot add them directly.
- **Not supported in groups:** interactive messages, calling, disappearing or view-once messages, and auth or commerce messages.
- **Also excluded:** Business-app numbers and numbers on Multi-solution Conversations cannot use groups.
- Groups use per-message pricing.

### 2e. Meta's own and consumer-side agent routes
- **3P Agents (consumer side, beta).** The WhatsApp "Terms of Service for Use of Third Party Agents" were last updated 2026-08-25.
  - Users connect "third-party artificial intelligence agents, bots, and automated services" through a WhatsApp-provided "3P Platform".
  - Users "may connect up to five (5) 3P Agents at any time".
  - Chats are "not end-to-end encrypted", and the Agent Provider "receives, processes, and stores your messages in an unencrypted form".
  - The platform is free for now. Users must be 13 or older.
  - **[secondary, WABetaInfo 2026-09-03 / Nexuswild 2026-09-24]:** rollout is limited to beta testers in unnamed countries. The user generates an API key in WhatsApp and pastes it into the agent's platform. Only 1:1 chats are supported, not groups.
  - **I found no developer documentation.** Country availability, whether an agent can start conversations proactively, and rate limits are all [unknown].
- **Meta Business Agent / Business Agent Platform** (announced 2026-06-03): Meta's first-party AI that serves a business's own customers. It is not a route for a third-party personal assistant.

### 2f. BSPs (accessed 2026-10-11)
- **Twilio:**
  - $0.005 handling fee per message (inbound or outbound) on top of Meta's fees.
  - $0.001 per failed message. "Pricing current as of September 2026".
  - Twilio's headline "$0.0034" utility figure is its example, **not** an SG/IN rate.
- **360dialog:** WhatsApp API costs €49 per number per month (Regular) or €99 (Premium), plus Meta fees. Partner Platform starts at €250 per month plus €49 per channel.
- **Kapso:** Free, Pro and Platform tiers, with a "Platform" plan "for SaaS teams onboarding customer-owned WhatsApp numbers". Prices were not shown on the fetched page [unknown].
- A BSP does **not** change the section 4.7 policy, because the AI-provider clause binds Solution Providers too.

### Implication for Rift
- Rift is a general-purpose personal assistant offered to consumers in SG and IN. That is the use case section 4.7 prohibits, and neither country is carved out. The "business-specific AI is OK" exception covers a business answering *its own* customers about *its own* business; Rift is not that. Expect WABA termination risk if Meta classifies Rift as an AI Provider. Mitigations are [judgement, not verified]:
  - Position WhatsApp as a notification and approval channel ("incidental or ancillary"), with the product's core in the web portal.
  - Track whether 3P Agents opens to providers in SG/IN.
- **Proactive messages:** anything sent more than 24 hours after the user's last message needs an approved Utility or Marketing template, billed per delivery. Keep daily volume low to protect the quality rating.
- **Costs:** budget for every reply above 1,000 per number per month from 2026-10-01. A 50-user beta will probably exceed that.
- **Voice notes:** inbound audio arrives as OGG/Opus. Download it within 7 days via the 5-minute URL. Outbound voice must be mono Opus OGG, 16 MB or less.
- **Approve-before-send:** reply buttons (3 max, 20-character labels) fit "Send / Edit / Discard".
- **Groups:** not useful for Rift (8-participant cap, OBA required, no interactive messages).
- **Data:** do not train shared models on WhatsApp data. Fine-tuning a model for Rift's exclusive use is allowed.

### Sources (accessed 2026-10-11)
- Meta Terms preview (s.4.7): https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform-preview (via Exa extraction; the direct fetch returned an error page)
- https://www.whatsapp.com/legal/meta-terms-whatsapp-business
- https://www.whatsapp.com/legal/business-solution-terms (version dated 2026-03-06)
- https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-Platform (effective 2026-09-23; contains no AI clause)
- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers
- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
- https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages
- https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
- https://developers.facebook.com/docs/whatsapp/cloud-api/groups/
- https://www.whatsapp.com/legal/third-party-agents-terms
- https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/
- [secondary] https://mesej.io/guides/whatsapp-ai-providers-clause/ ; https://setscale.io/blog/whatsapp-ai-chatbot-what-meta-allows ; https://www.firstpost.com/tech/using-whatsapp-business-meta-to-put-a-price-on-these-services-from-today-14049588.html ; https://www.instantreply.co/blog/whatsapp-october-2026-pricing-change ; https://wabetainfo.com/whatsapp-is-rolling-out-chats-with-third-party-agents/ ; https://about.fb.com/news/2026/06/meta-business-agent/
- BSPs: https://www.twilio.com/en-us/whatsapp/pricing ; https://360dialog.com/pricing ; https://www.kapso.ai/pricing

---

## 3. Unofficial linked-device route (Baileys, whatsmeow)

### Facts
- **WhatsApp Terms of Service** (effective date shown as 2021-01-04). Under "Acceptable Use", users must not use the service in ways that:
  - "(e) involve sending illegal or impermissible communications such as bulk messaging, auto-messaging, auto-dialing, and the like; or"
  - "(f) involve any non-personal use of our Services unless otherwise authorized by us."
- Under "Harm To WhatsApp", users must not, "directly or through automated means":
  - "(a) reverse engineer … ; (c) gain or attempt to gain unauthorized access …"
  - "(h) distribute or make our Services available over a network where they could be used by multiple devices at the same time, except as authorized through tools we have expressly provided"
  - "(i) create software or APIs that function substantially the same as our Services and offer them for use by third parties in an unauthorized manner."
- **WhatsApp Help Center.** A "Temporarily banned" message "could mean you're using an unofficial version of WhatsApp or harvesting information". If the user doesn't switch, "your account might be permanently banned". Unofficial apps "violate our Terms of Service".
- **Baileys README:** "not affiliated, associated, authorized, endorsed by … WhatsApp" and "We discourage any stalkerware, bulk or automated messaging usage."
- **Ban rates:** I have no source that quantifies how often accounts are banned [unknown]. Enforcement is at Meta's discretion.
- **Interoperability:** "Third-party chats" (DMA interoperability) is an EU-only effort and is separate from 3P Agents (secondary, Techgenyz 2026-09-22). It is not relevant to SG/IN.

### Implication for Rift
- Running a linked-device session on each user's own WhatsApp number to power a hosted, multi-tenant commercial product breaches clauses (e), (f), (h) and (i). It puts **the user's personal WhatsApp account** at risk of a ban, and it makes Rift a party to an ToS violation.
- It also bypasses the 24-hour window and template rules. That is likely to be viewed as "auto-messaging".
- If it is used at all, require explicit, informed opt-in from each account owner, disclose the ban risk in plain words, and start with internal test numbers [judgement]. See ADR-0002.

### Sources (accessed 2026-10-11)
- https://www.whatsapp.com/legal/terms-of-service
- https://faq.whatsapp.com/1848531392146538/?locale=en_US ; https://faq.whatsapp.com/1217634902127718
- https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/README.md
- [secondary] https://techgenyz.com/whatsapp-test-chats-third-party-agents-iphone/

---

## 4. Google OAuth, Gmail and Calendar

### Facts
- **Gmail scope classes** (Gmail API scopes page, matched by the Google Cloud "Restricted Scopes" list):
  - **Restricted:** `https://mail.google.com/`, `gmail.readonly`, `gmail.compose`, `gmail.insert`, `gmail.modify`, `gmail.metadata`, `gmail.settings.basic`, `gmail.settings.sharing`.
  - **Sensitive:** `gmail.send`, plus the add-on `current.message.metadata`/`readonly` scopes.
  - **Non-sensitive:** `gmail.labels` and the add-on `current.action.compose`/`message.action` scopes.
  - Google's page: "If you store restricted scope data on servers (or transmit), then you must go through a security assessment."
  - Note: some blogs (for example meetorbis.com) claim `gmail.modify` is "sensitive". **That is wrong according to Google's own docs.**
- **Calendar.** None of the Calendar scopes appear on Google's Restricted Scopes list, so Calendar is **not restricted**. Whether a specific Calendar scope is sensitive or non-sensitive was not stated on the Calendar scopes page [unverified]. The Cloud Console shows the classification when you add the scope.
- **Security assessment (CASA):**
  - "applications requesting access to restricted scopes must undergo an annual security assessment".
  - It uses the App Defense Alliance CASA framework, based on OWASP ASVS. Apps are assigned assurance level **AL1 or AL2**.
  - Passing earns a Letter of Validation. "All applications must be revalidated every year."
  - It is the final step of restricted-scope review, and Google's Trust & Safety team contacts you when it is time.
  - Annual re-verification is required for restricted-scope apps.
- **CASA cost and time [secondary, assessor and blog claims only].** TAC Security's "Tier 2" is reportedly $540–$1,800 and "Tier 3" $4,500, with assessors quoting 1–3 weeks. One developer reported 8 working days. I could not load TAC's own page.
- **Unverified-app cap** ("Manage App Audience"): "100 new users in total, after the app presents the unverified app screen". "The user cap applies over the entire lifetime of the project, and it cannot be reset or changed."
- **Testing status:** "limited to up to 100 test users". "Authorizations by a test user will expire seven days from the time of consent", and refresh tokens expire with them. The exception is apps requesting only name, email, profile and openid scopes.
- **When verification is not required:** personal-use apps with "fewer than 100 users" (users click through the warning), and dev/testing/staging projects. The 100-user cap still applies until verification succeeds. Internal (Workspace-org-only) apps are also exempt.
- **Refresh tokens:**
  - "limit of 100 refresh tokens per Google Account per OAuth 2.0 client ID". When the limit is reached, the oldest token is invalidated.
  - A token expires if unused "for six months".
  - It is revoked when "The user changed passwords and the refresh token contains Gmail scopes".
- **Incremental authorization:** Google says "It is generally a best practice to request scopes incrementally, at the time access is required".
- **Gmail push (Pub/Sub):**
  - `users.watch` publishes to a Cloud Pub/Sub topic. You must grant publish rights to `gmail-api-push@system.gserviceaccount.com`.
  - "You must call the watch at least once every 7 days … We recommend calling `watch` once per day."
  - Rate limit is "one event per second" per watched user; excess events are dropped. Notifications "might be delayed or dropped", so fall back to periodic `history.list`.
- **Calendar push:**
  - Channels are created per resource via `watch`, which needs an HTTPS webhook with a valid certificate. The channel `id` can be up to 64 characters and the `token` up to 256.
  - Expiry is the earlier of your requested time and Google's internal limits. "there's no automatic way to renew a notification channel", so you replace it with a new `watch`.
  - "Notifications are not 100% reliable." The maximum channel lifetime is **not stated** in the docs [unknown].
- **Limited Use / AI policy** (Workspace API User Data Policy, updated 2026-09-03). Prohibited: "Transferring, selling, or using user data to create, train, or improve a machine learning or artificial intelligence model beyond that specific user's personalized model". Humans may not read user data except with explicit consent, for security, or for legal reasons. A Limited Use disclosure is required on the app's site.

### Implication for Rift
- To read inboxes, Rift needs `gmail.readonly` or `gmail.modify`, both **restricted**. That means OAuth verification plus annual CASA before it can go beyond 100 grants.
  - A drafts-only design using `gmail.compose` is also restricted. A send-only design using `gmail.send` is sensitive.
  - **The approve-before-send flow is cleanest with `gmail.modify`.** It needs read access plus send, and it avoids permanent deletion.
- **The 100-user cap counts Google accounts that grant access, not Rift users.** With several Google accounts per user, about 50 beta users could exhaust it, and every developer login burns it too.
  - Use a separate GCP project for dev and staging.
  - Start verification and CASA now.
  - Do not plan on "Testing" status for the beta: its 7-day expiry breaks proactive background access.
- **Plan for token death.** A password change revokes Gmail-scoped tokens. Build a re-consent nudge via WhatsApp template and portal.
- **Scheduler:** re-run Gmail `watch` daily for every connected account. Renew Calendar channels before their `expiration`. Run a periodic reconciliation sync, because pushes can drop.
- **Request scopes incrementally**, for example Calendar first and Gmail later, to reduce consent friction.
- **LLM processing** of a user's own mail for that user is consistent with Limited Use. Never train shared models on it, and do not let staff read it without documented consent.

### Sources (accessed 2026-10-11)
- https://developers.google.com/workspace/gmail/api/auth/scopes
- https://support.google.com/cloud/answer/13464325 (Restricted Scopes)
- https://developers.google.com/workspace/calendar/api/auth
- https://support.google.com/cloud/answer/13463073 (OAuth App Verification)
- https://support.google.com/cloud/answer/13465431 (Security Assessment / CASA)
- https://support.google.com/cloud/answer/15549945 (Manage App Audience, user cap, Testing)
- https://support.google.com/cloud/answer/13464323 (When verification is not needed)
- https://developers.google.com/identity/protocols/oauth2 (refresh token expiry, incremental auth)
- https://developers.google.com/workspace/gmail/api/guides/push
- https://developers.google.com/workspace/calendar/api/guides/push
- https://developers.google.com/workspace/workspace-api-user-data-developer-policy
- [secondary] https://medium.com/@vuhrmeister/casa-tier-2-audit-what-to-expect-63e8ece95d1b ; https://www.switchlabs.dev/post/casa-tier-2-tier-3-security-review-providers-pricing-and-the-cheapest-option ; https://deepstrike.io/blog/google-casa-security-assessment-2025

---

## 5. Using a user's Claude or ChatGPT subscription; Claude API basics

### Facts: Anthropic
- **Claude Code "Legal and compliance" page, "Authentication and credential use":**
  - "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."
  - "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens."
  - "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice."
- **Narrow carve-out: hosting Claude Code itself.** Under the Commercial Terms, a platform may pre-install or run **the unmodified Claude Code binary**, provided:
  - It does not disable the built-in auth methods.
  - Each end user authenticates with their own API key, subscription or 3P-provider credential.
  - The platform does not "pay for, resell, or intermediate Claude usage on their end users' behalf".
  - That condition applies to hosting Claude Code. It does **not** restrict Rift calling the API with its own key.
- **Background [secondary]:** enforcement against third-party harnesses began in January 2026, and the wording was clarified in February 2026 (The Register, 2026-02-20).
- **Claude API pricing** (platform.claude.com pricing page). Columns are base input / 5-minute cache write / 1-hour cache write / cache read / output, per MTok:

  | Model | Input | 5-min write | 1-h write | Cache read | Output |
  |---|---|---|---|---|---|
  | Claude Opus 5.5 (`claude-opus-5-5`) | $4 | $5 | $8 | $0.20 | $20 |
  | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | $2 | $2.50 | $4 | $0.10 | $10 |
  | Claude Haiku 5.5 (`claude-haiku-5-5`), prompts ≤100K | $0.10 | $0.125 | $0.20 | $0.01 | $0.50 |
  | Claude Haiku 5.5, prompts >100K | $0.50 | $0.625 | $1 | $0.05 | $2.50 |
  | Claude Fable 5.1 (`claude-fable-5-1`) | $10 | $12.50 | $20 | $0.25 | $50 |

  - **Model IDs and context windows** come from the bundled claude-api skill, cached 2026-10-06: the 5.x models have a 1M context window.
  - **Batch API:** Opus 5.5 is $2/$10 per MTok.
- **Prompt caching** (prompt-caching doc):
  - The default TTL is 5 minutes. A 1-hour TTL is available.
  - Writes cost 1.25× base input (5-minute) or 2× (1-hour). Reads cost 0.1× base, with per-model exceptions (Opus 5.5 reads are $0.20, i.e. 0.05×).
  - **Minimum cacheable prompt** is **512 tokens** for Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.1 (4,096 for Haiku 4.5). Shorter prompts are processed uncached, with no error.
  - Up to 4 breakpoints.
- **Data residency:** "using `inference_geo: "us"` applies a 1.1x pricing multiplier. `inference_geo: "global"` (default) uses standard pricing." Only `us` or `global` are offered on the first-party API. Bedrock and Google Cloud have independent regional pricing. Bedrock availability in ap-southeast-1: [not checked].

### Facts: OpenAI
- **Codex auth docs:** "Sign in with ChatGPT for subscription access" or "Sign in with an API key for usage-based access". Use an API key "for programmatic Codex CLI workflows, such as CI/CD jobs".
- **"Sign in with ChatGPT" (SIWC):**
  - Quickstart: "currently available to selected commercial partners through a limited trial. ChatGPT plan usage is available to all open-source partners and selected private clients."
  - Cookbook (2026-09-28): "If you're building a paid or remotely hosted app, join the waitlist to request access before offering it to users."
  - Help Center: Go, Plus and Pro users can choose to let participating apps use their plan, with per-app weekly limits.

### Implication for Rift
- Rift **cannot** let users plug in their Claude Pro/Max subscription to power Rift's hosted agent, whether via the Agent SDK or any other OAuth route. It must use its own Anthropic API key, or Bedrock or Vertex, and absorb or pass on the cost.
- Bringing a ChatGPT plan is possible only if OpenAI accepts Rift from the SIWC waitlist.
- **Cost levers:**
  - Keep the system prompt and tool list stable and above the 512-token minimum so they cache.
  - Use the 1-hour TTL for proactive jobs that fire less often than every 5 minutes.
  - Route classification and triage to Haiku 5.5 or Sonnet 5.5.
- **Residency:** inference cannot be pinned to SG or IN on the first-party API. Disclose cross-border processing in consent notices (see section 6).

### Sources (accessed 2026-10-11)
- https://code.claude.com/docs/en/legal-and-compliance (fetched as `.md`)
- https://platform.claude.com/docs/en/about-claude/pricing.md
- https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md
- claude-api skill bundled reference (model table cached 2026-10-06)
- https://developers.openai.com/codex/auth.md
- https://developers.openai.com/siwc/quickstart ; https://developers.openai.com/siwc/request-client-id ; https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt
- https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites
- [secondary] https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546

---

## 6. Privacy law: Singapore PDPA and India DPDP Act 2023 with the 2025 Rules

### Singapore PDPA: facts
- **Breach notification** (PDPA s.26C–26D; PDPC guide):
  - Assess whether the breach is notifiable "within 30 calendar days".
  - If notifiable, tell the PDPC "as soon as is practicable, but in any case no later than 3 calendar days after the day the organisation makes that assessment".
  - Tell affected individuals at the same time or afterwards.
- **What is notifiable:** a breach is notifiable if it is likely to cause significant harm (using the prescribed data classes in the DBN Regulations 2021) **or** if it affects "500 or more individuals".
- **Children** (PDPC Advisory Guidelines, 2024-03-28):
  - "Where the child is below 13 years of age, the organisation must obtain consent from the child's parent or guardian."
  - A child aged 13 to 17 may consent if the policies are "readily understandable", unless there is reason to doubt the child's understanding.
- **Consent** (PDPA s.13) is the primary basis for processing.
- **Overseas transfer:** PDPA s.26, the Transfer Limitation Obligation. **I did not read its text** [unverified]. It is generally understood to require a comparable standard of protection for data sent outside Singapore, not localisation. Confirm with the PDPC's Transfer Limitation guidance.

### India DPDP Act 2023 and DPDP Rules 2025: facts
- **Rules notified** 2025-11-13 (G.S.R. 846(E); the press release says published 2025-11-14). Commencement is phased:
  - Rules 1, 2 and 17–21 immediately.
  - Rule 4 (Consent Managers) after 1 year, around 2026-11-13.
  - Rules 3, 5–16, 22 and 23 (notice, security, breach, children, rights, transfers) after 18 months, **around 2027-05-13**.
- **Deadline status:** on 2026-08-12 the government told the Lok Sabha that the deadline is about May 2027 (TechObserver, 2026-08-17). A January 2026 MeitY proposal to compress it to 12 months (2026-11-13) was reported but **I found no evidence it was notified** [unverified].
- **Child:** "an individual who has not completed the age of eighteen years" (s.2(f)).
  - s.9(1): "verifiable consent of the parent" is required before processing.
  - s.9(3): "shall not undertake tracking or behavioural monitoring of children or targeted advertising directed at children".
  - Rule 10: the fiduciary must take due-diligence steps to confirm that the parent is an identifiable adult.
- **Breach notification** (Rule 7):
  - Tell each affected Data Principal without delay.
  - Tell the Board without delay, followed by a detailed report "within seventy-two hours of becoming aware".
- **Notice** (Rule 3): an itemised description of the data, the specific purposes, and how to withdraw consent "with the ease … comparable" to giving it.
- **Security** (per the Gazette summary): safeguards including encryption and access control, and processing logs kept for at least 1 year. Grievances must be resolved within 90 days.
- **Penalties** (Schedule):
  - Up to ₹250 crore for failing to take security safeguards.
  - Up to ₹200 crore each for breach-notice failures and for violating the children's obligations.
  - Up to ₹50 crore for other breaches.
- **Cross-border transfer:** s.16 allows the government to restrict transfers to notified countries (a "negative list"). **I did not read the text of s.16 or any notified list** [unverified].

### Implication for Rift
- **Age gate at 18+ for the beta.** Under DPDP any under-18 is a child. An agent that monitors inbox and calendar is plausibly "tracking or behavioural monitoring", which s.9(3) bars outright. Separately, Singapore requires parental consent under 13.
- **Third-party data in inboxes.** Email and chat content includes data about *other people*, such as counterparties. Under both laws, limit retention, avoid human review, and do not train on it.
- **Consent UX:** give a standalone, itemised notice per data source (Gmail, Calendar, WhatsApp). Make withdrawal one tap, matching the ease of opt-in. Keep consent records.
- **Incident runbook:** for India, report to the Board within 72 hours. For Singapore, assess within 30 days, notify the PDPC within 3 days of that assessment, and notify if 500 or more people are affected. Note that WhatsApp and Gmail credentials in a breach likely count as "significant harm" [unverified mapping to the DBN schedule].
- **Residency:** neither law, as verified here, mandates local storage for ordinary fiduciaries. Hosting in AWS ap-southeast-1 with inference in `global` or `us` is a cross-border flow that must be disclosed and safeguarded, subject to the unverified s.16 and Transfer Limitation points above.

### Sources (accessed 2026-10-11)
- https://sso.agc.gov.sg/Act/PDPA2012 (s.26C–26D)
- https://www.pdpc.gov.sg/-/media/files/pdpc/pdf-files/other-guides/guide-on-managing-and-notifying-data-breaches-under-the-pdpa-15-mar-2021.pdf
- https://www.pdpc.gov.sg/-/media/files/pdpc/pdf-files/advisory-guidelines/advisory-guidelines-on-the-pdpa-for-children%27s-personal-data-in-the-digital-environment_mar24.pdf
- https://sso.agc.gov.sg/SL/PDPA2012-S64-2021 (DBN Regulations 2021; direct fetch returned 403, so content was taken via the PDPC guide)
- https://egazette.gov.in/WriteReadData/2023/248045.pdf (DPDP Act 2023)
- https://gazettetracker.com/g/CG-DL-E-14112025-267650 (DPDP Rules 2025, G.S.R. 846(E))
- https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- [secondary] https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2025/11/dpdp-rules-2025-guidance-to-dpdp-act-implementation.pdf ; https://www.cyrilshroff.com/wp-content/uploads/2025/11/Client-Alert-DPDP-Rules-Nov-2025.pdf ; https://techobserver.in/news/egov/dpdp-compliance-deadline-may-2027-india-data-protection-328129/ ; https://www.financialexpress.com/business/news/dpdp-compliance-timeline-may-be-cut-to-12-months/4116289/
