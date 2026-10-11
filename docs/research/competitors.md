# Competitive landscape

> Status: Current · Researched 2026-10-11 · Owner: Harshith (tech), Shaurya (product)
> Recheck every claim before external use. Tags: **[V]** verified on the vendor's own page; **[S]** secondary source (press, aggregator); **[N]** from the team's Notion Agent Flow Maps (hands-on test, 9–10 Oct 2026); **[snippet]** seen only in a search result, unverified. "Unknown" means not found on any page opened.

## Summary

The market splits into three groups. Messaging-native personal agents (Folk, Instinct, Town, Poke, Tomo, Pally, Martin, Luzia, Zapia, Fo) compete on channel and onboarding speed. Big-lab always-on agents (Grok Bot, OpenAI Dots, Gemini Spark, Meta Muse, Claude) bring their own cloud computers and strong safety models, but none of them targets family logistics on WhatsApp. Family organisers (Ohai, Anna) target Rift's first persona but run on SMS or their own app.

Three facts shape Rift's strategy more than any single competitor:

1. **Meta bars general-purpose AI assistants from the official WhatsApp Business Platform outside the EU/EEA and Brazil** (§4.7, in force since 2026-01-15, current text dated 2026-09-23). Singapore (+65) and India (+91) are not exempt. OpenAI, Perplexity and Microsoft left WhatsApp; Poke fell back to Telegram; Zapia moved to its own app. See [platform-constraints.md](platform-constraints.md#2-whatsapp-business-platform-cloud-api).
2. **Nobody does WhatsApp groups well.** Town's own docs say it cannot read other chats, push briefings reliably, or work in groups. Folk is 1:1 only. Pally has the best group model but lives on iMessage/RCS/Telegram and only *reads* WhatsApp via linked devices.
3. **Trust is the open flank.** Instinct and Pally train on user data by default; Instinct's terms let it make binding bookings; Martin's proactive drafts can send without documented approval; OpenAI Dots memory cannot be viewed or edited. Approval-first and visible memory are differentiators, not table stakes. "No training by default" holds only for processing on Rift's own API keys: when a user's agent runs on their own Claude or ChatGPT plan (ADR-0016), those plans train by default unless the user opts out.

## Positioning map

```mermaid
quadrantChart
    title Personal agents: channel reach vs trust controls (2026-10)
    x-axis "Own app / web first" --> "Lives in the user's messaging"
    y-axis "Weak user control" --> "Strong user control (approval, visible memory, no training)"
    quadrant-1 "Rift's target"
    quadrant-2 "Safe but separate app"
    quadrant-3 "Separate app, weak control"
    quadrant-4 "Convenient, risky"
    "OpenAI Dots": [0.18, 0.42]
    "Gemini Spark": [0.15, 0.55]
    "Grok Bot": [0.22, 0.62]
    "Meta Muse": [0.62, 0.78]
    "Claude": [0.10, 0.70]
    "Folk": [0.82, 0.74]
    "Town": [0.55, 0.72]
    "Instinct": [0.80, 0.28]
    "Pally": [0.86, 0.50]
    "Martin": [0.70, 0.25]
    "Poke": [0.78, 0.40]
    "Tomo": [0.84, 0.38]
    "Zapia": [0.40, 0.40]
    "Luzia": [0.66, 0.46]
    "Ohai": [0.60, 0.45]
    "Anna": [0.30, 0.60]
```

Placement is judgement from the evidence below, not measurement. "Lives in messaging" scores the main surface; "user control" scores approval-before-send, viewable/editable memory and training defaults.

## Table stakes vs differentiators

| Capability | Status in market | Rift stance |
|---|---|---|
| Chat-first onboarding, result before any connection | Table stakes (Folk, Instinct: 2–4 reminders after 3 messages, nothing connected) [N] | Must have |
| Ask for Google only when a task needs it, one link in chat | Table stakes (Folk, Luzia, Instinct) [N] | Must have |
| Multiple Gmail/Calendar accounts | Table stakes (Martin: up to 5) [V] | Must have (DEC-16) |
| Morning brief / scheduled routines | Table stakes (Town, Lindy, Folk, Zapia, Gemini Daily Brief) | Must have |
| Voice notes, photos, PDFs in | Common | Must have |
| Approval before send/book/buy | Common but inconsistent (Folk, Town, Pally yes; Martin, Zapia scheduled sends no) | Differentiator if universal and visible |
| Visible, editable, sourced memory | Rare (Folk brain, Lindy versioned files, Claude Topics, Muse memory files) | Differentiator (DEC-18) |
| No training on user data by default | Rare (Instinct, Pally train by default) | Differentiator only for Rift-keyed processing; box path follows the user's own plan setting (Q17) |
| WhatsApp groups, mention-only, privacy-safe | Almost absent (Town, Folk: none; Pally: iMessage groups) | Core differentiator, highest risk |
| Household / two-parent model | Rare (Instinct Trusted people, Anna partner invite, Ohai) | Differentiator (DEC-17) |
| Own cloud computer / computer use | Big labs (Grok Bot, Dots, Spark, Muse), Folk | Not in v1 (see ADR-0006) |

## Gaps Rift can own

1. **Family coordination where families already talk: WhatsApp groups in Singapore and India.** No verified competitor does mention-only participation in existing WhatsApp family groups with approval-before-send. This is also the riskiest route (linked device, ToS) — see ADR-0002.
2. **Approval and attribution as the product.** Fo sends from its own identity "never as you"; Rift plans to send from the user's number. That only works if every outbound shows sender account, recipient and exact text before it goes (Notion story 05).
3. **Memory a 45-year-old can audit.** Source, date, "confirmed vs inferred", correct once (stories 10–11). Competitors that offer it bury it in a dashboard; Rift should surface it in chat ("Saved: Ava's swim is Fridays 4pm — from the school email of 3 Oct").
4. **Honest proactivity.** Folk confirmed a reminder that never arrived; Luzia's arrived 40 s late [N]. A reminder that reliably fires on time is a trust moat.

## Risks from the landscape

- **Channel policy.** The official WhatsApp route is closed to Rift's use case in SG/IN; the unofficial route breaches WhatsApp ToS. Poke and Zapia show the fallback: Telegram or an own app. Rift needs a second channel from day one (ADR-0002).
- **Unit economics.** Poke was "expensive to run" before Cognition bought it [V TechCrunch 2026-07-24]. Rift pays for inference itself (ADR-0005), so cost per active user must be measured from the first beta user.
- **Big-lab entry.** Meta Muse runs natively inside WhatsApp (US-only today) with editable memory and a separate approval agent ("Sentinel"). If Muse reaches SG/IN, it owns the default slot.
- **Accuracy.** Milo (family assistant, YC W20) shut down on 2026-01-12; its founder said it was "too early to build the kind of AI that reliably… lightens the load" [V]. Family schedules punish errors.

---

## Product profiles

### Messaging-native personal agents

#### Folk (folk.com, Nozomio Labs)
- **Positioning:** "a friend that lives in iMessage, Telegram, and WhatsApp and keeps you on track." Most users 18–24. [V folk.com, llms-full.txt]
- **Channels:** iMessage, Telegram; WhatsApp "rolling out by region". WhatsApp delivered via Photon, an official Meta Business Technology Provider — so likely the official Cloud API (inference). [V folk.com/faq, /subprocessors]
- **Onboarding:** website chat, taps, prefilled first text with a code; 2 reminders after 3 messages [N]. Docs describe phone-number signup [V].
- **Integrations:** Gmail, Calendar, Drive, Docs, Sheets, Outlook, Teams, Notion, Slack, Linear, Todoist, Strava, read-only bank via Plaid, 1,000+ apps, any MCP. Google consent asks Gmail read/change/send, Calendar, all Drive, Tasks, Contacts [N]. BYO Anthropic/OpenAI/OpenRouter keys. [V]
- **Proactivity:** scheduled skills, watchers, morning brief; quiet hours 23:00–07:00; isolated cloud computer per user. [V]
- **Memory:** "read, edit or delete individual memories" at a dashboard "brain". [V]
- **Approval:** "anything that sends, books, buys, or shares something waits for your ok." [V]
- **Price:** Free; Pro US$9.99/mo (US$5 in some countries); Max US$100/mo. Own pages conflict on free-tier limits. [V]
- **Funding:** US$6.2M seed (CRV, BoxGroup, LocalGlobe). [V trynia.ai]
- **Weakness seen:** a confirmed 1:09 reminder never arrived; no groups. [N]
- **Lesson:** fastest path to a first result; copy the code-in-first-text pattern; beat it on reliability and groups.

#### Luzia (luzia.com)
- **Positioning:** free mass-market assistant; "LuziClaw" agent mode reads the user's own WhatsApp. 90M users claimed (Jul 2026). [S]
- **Channels:** own app primary; WhatsApp and Telegram secondary. LuziClaw relaunched on WhatsApp in Spain (EU carve-out) Jun–Jul 2026. [S]
- **Linked device:** reads the user's own chats, groups included; started the connection without a clear yes [N]. Sending is "deliberately switched off". [S larazon.es]
- **Google:** Gmail read/draft/send + Calendar only — the narrowest ask observed. [N]
- **Price:** free; Luzia+ US$4.99/mo. [V terms]
- **Funding:** ~US$49M (Prosus, Khosla). [V]
- **Meta policy:** filed with Brazil's CADE with Zapia; stayed on WhatsApp where regulators protected it. [S]
- **Lesson:** narrow first consent; never start linked-device reading without explicit consent.

#### Instinct (instinct.com)
- **Positioning:** "Personal assistant… text or call it." iMessage, WhatsApp, calls, Mac app; own email per agent since 2026-09-08. Invite-only beta. [V]
- **Onboarding:** phone + SMS code, then link WhatsApp; 4 reminders after 3 messages with nothing connected; asks for Google only when a task needs it. [N]
- **Household:** "Trusted Person" agent-to-agent network, explicit approval per connection. [V]
- **Trust:** terms appoint it as the user's agent for binding transactions; training on by default; reported unwanted bookings. [V/S]
- **Funding:** US$250M Series B at US$2.5B (Aug 2026). [V qz.com]
- **Lesson:** best "value before access" flow; its agency and training defaults are Rift's opening.

#### Town (town.com)
- **Positioning:** "The AI Assistant That Does the Work." Knowledge workers. [V]
- **WhatsApp limits in its own docs:** cannot read other chats, user must message first, reliable briefings "No (Meta limitation)", 1:1 only. A reminder becomes a calendar event. [V town.com/docs/integrations/whatsapp]
- **Onboarding:** Google sign-up grants the mailbox; 8-step wizard; 3 routines on by default; profile built from mail (still loading after 2.5 min). [N]
- **Approval:** default "Ask before any changes"; per-tool Auto/Ask/Always. [snippet]
- **Memory:** user-editable wiki. [snippet]
- **Price:** Free (30 chats/mo), US$15, 49, 99, 199/mo. [V]
- **Funding:** US$55M Series A, a16z (2026-06-03). [V]
- **Lesson:** proves the official-API ceiling on WhatsApp.

#### Pally (pally.com)
- **Positioning:** "One text away from done." Free. YC S25, US$5.2M seed. [V]
- **Channels:** iMessage, RCS, SMS, Telegram, calls. WhatsApp only as a *data source* via Linked Devices — reads and can reply in the user's chats. [V pally.com/ai]
- **Group model (best in market):** asks the adder privately before joining; speaks only on name or reply; each person's request runs on their own Pally with private approvals; minimal sharing (free/busy, not titles); group memory holds only what the group said. [V pally.com/group-chats]
- **Trust:** checks before send/book/buy; trains on data unless opted out. [V]
- **Lesson:** closest threat to Rift's linked-WhatsApp angle; adopt its group-privacy rules wholesale.

#### Poke (poke.com, The Interaction Company)
- **Channels:** Apple Messages, Telegram, RCS; WhatsApp "temporarily unavailable (except in Italy and Brazil)" since 2026-02-02. First AI agent approved on Apple Messages for Business. [V]
- **Onboarding:** nine web steps and a paid-plan offer before the first chat. [N]
- **Price:** Free / US$19 / US$199 per month. [V]
- **Corporate:** acquired by Cognition 2026-07-23; "expensive to run". EU complainant against Meta. [V/S]
- **Lesson:** even well-funded agents lost WhatsApp; keep a fallback channel and watch cost.

#### Martin (trymartin.com, YC S23)
- **Channels:** call, SMS, WhatsApp, email, Slack, iOS. Up to 5 Gmail/Outlook accounts. [V]
- **Background tasks:** briefings, proactive drafts, triage, wake-up calls, reminders. Proactive drafts can send with no documented approval. [V]
- **Onboarding:** three survey taps, then a paywall with no skip. [N]
- **Price:** US$21/30 per month billed yearly; US$35/49 monthly. [V]
- **Lesson:** multi-account is table stakes; paywall-first is the anti-pattern.

#### Tomo (tomo.ai, Mapo Labs)
- **Positioning:** goals and accountability "in your texts"; iMessage, no WhatsApp. 10k+ paying users in 3.5 months at US$19.99+/mo; US$5M seed (Bain Capital Ventures). [V]
- **Groups:** can join; group memories can surface in members' private chats. [V terms]
- **Lesson:** daily accountability drives retention; group-to-private memory leakage is a privacy anti-pattern Rift must not copy.

#### Lindy (lindy.ai)
- **Channels:** Slack first, iMessage/SMS/RCS, email. No WhatsApp. [V]
- **Onboarding:** first task starts by itself; seven routines on by default. [N]
- **Memory:** visible, editable, versioned `.memory/` files with restore. [V]
- **Approvals:** per-integration rules, but only enforced in shared Slack threads. [V]
- **Price:** US$49.99 per active user/month (team notes said US$29.99 — outdated). [V]
- **Lesson:** copy versioned memory; approvals must not depend on the channel.

#### Fo by Wajo (wajo.ai)
- **Positioning:** calls, emails and coordinates "with human help when the task needs it". [V]
- **Onboarding:** Gmail + Calendar on screen 2; six suggested tasks from the user's mail 15 s later. [N]
- **Safety:** draft-only / ask-first / autonomous modes; single-use card per purchase; **never sends as the user**; no third-party training; human EA escalation. [V]
- **Lesson:** "show what I learned" right after connection is the wow moment; own-identity sending is the safer alternative to Rift's send-as-you.

#### Zapia (zapia.com)
- **Positioning:** "the AI that runs your WhatsApp." LatAm; 28 people; US$19.3M raised. [V]
- **Meta response:** stopped replying on WhatsApp from 2025-12-22; moved users to its own app; WhatsApp is now a linked-device *connector* for the user's own number; "@zapia" in any chat. [V/S]
- **Google:** passed CASA Tier 2. [V]
- **Scheduled sends:** no documented per-send review. [V privacy]
- **Price:** Free / US$9.99 / US$99.99 per month. [V]
- **Lesson:** the "own app + linked WhatsApp connector" model is a working template for Rift's fallback (ADR-0002, option B).

### Big-lab always-on agents

#### Grok Bot (xAI, built with Cursor)
- **Launched** 2026-08-11. "Your team of always-on agents… their own computer… keep working 24/7." Desktop, mobile, and @bot on X. No native WhatsApp. (t.me/GrokAI is the separate Grok chatbot, not Grok Bot.) [V x.ai, docs.x.ai]
- **Safety:** approval cards (Allow once / Always / Deny); model-based "Auto Review" before tool calls; approvals for unattended work expire after ~10 min; passwords, 2FA, CAPTCHA and payments hand control back to the user. [V]
- **Memory:** per-Bot preferences and work summaries; all of a user's Bots share one cloud computer — "Do not use separate Bots as a security boundary." [V]
- **Architecture (Lee Robinson, Stanford CS146S, 2026-10-09):** sleeping server + Firecracker VM woken by triggers; thin client / thick server with a single `send_to_user` tool; Temporal durable workflows; priority queue with message batching; tool search; sub-agents as durable workflows; prompt-cache discipline; layered memory (core facts, dated logs, scratchpad, files). Mapped to Rift decisions in [architecture/overview.md](../architecture/overview.md#2-design-principles).

#### OpenAI Dots
- **Launched** 2026-09-29 for Pro and Business Premium; own cloud computer; 4,000+ apps; Slack/Teams; no WhatsApp. [V]
- **Proactivity:** background research uses **read-only** tools. [V]
- **Memory:** "You currently cannot view, delete or directly modify individual dot memories." [V help.openai.com]
- **Rules:** four-level Custom Rules + Auto-review. [V]
- **Note:** ChatGPT Pulse sunset 2026-06-22 in favour of scheduled tasks; ChatGPT left WhatsApp 2026-01-15 and returned in the EEA only on 2026-07-13. [V]

#### Gemini Spark and Daily Brief (Google)
- **Daily Brief:** opt-in morning digest from Gmail and Calendar (US, paid tiers). [V]
- **Spark:** "a 24/7 personal AI agent"; asks first before high-stakes actions; not in EEA/UK; Pro in India since Jul 2026 [snippet]. Google warns an offline schedule may complete an unintended action. [V]

#### Meta Muse
- **Launched** 2026-09-08, US-only, 18+; app, web, and **directly in WhatsApp** (Meta's own product, so §4.7 does not apply). [V about.fb.com]
- **Safety:** separate "Sentinel" agent approves all egress and connector actions (one-time, session, task, time-bound or perpetual); credentials hidden from the model; full audit trail. [V research.meta.ai]
- **Memory:** "memory files, which you can read and edit directly." [V]
- **Price:** Free (limited), US$20 and US$100/mo. [V]
- **Lesson:** the strongest reference design for approvals; the biggest strategic threat if it launches in SG/IN.

#### Claude (consumer)
- Scheduled tasks run with no device online (Max, Jul 2026); memory listed under Settings → Memory, editable and deletable. No WhatsApp. [V]

### Family organisers

#### Ohai.ai ("O")
- "Your Household Manager. Just text or talk." SMS + app; calendar conflict detection; email-extracted events are *suggested*, not silently added; humans in the loop. Price unverified. US$6M seed. [V/S]

#### Anna (hianna.ai)
- "Your family's personal assistant… Proactive, not reactive." App that reads email, WhatsApp, calendar and school apps; partner invite; drafts and sends email "after approval". US$20/mo. [V]

#### Milo (joinmilo.com) — shut down 2026-01-12
- SMS family assistant with human "Parent Reviewer"; US$40–100/mo. Closed because reliability was not good enough. [V]

---

## Sources

All accessed 2026-10-11 unless marked [N].

- Team Notion: Agent Flow Maps (screens 9–10 Oct 2026) and Agent Onboarding Flows database [N]
- Policy: [Meta Terms for WhatsApp Business Platform §4.7](https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform) · [AI Providers pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers) · [TechCrunch 2025-10-18](https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/) · [EC IP/26/1276](https://europa.eu/newsroom/ecpc-failover/pdf/ip-26-1276_en.pdf) · [CADE 2026-04-23](https://www.gov.br/cade/en/matters/news/cade-upholds-daily-fine-against-meta-and-whatsapp-for-failure-to-comply-with-interim-measure) · [WhatsApp ToS](https://www.whatsapp.com/legal/terms-of-service)
- Folk: [folk.com](https://www.folk.com/) · [faq](https://www.folk.com/faq) · [pricing](https://www.folk.com/pricing) · [subprocessors](https://www.folk.com/subprocessors) · [docs](https://www.folk.com/docs/getting-started) · [seed](https://trynia.ai/blog/announcing-nozomio-seed-round)
- Luzia: [luzia.com](https://www.luzia.com/) · [terms](https://www.luzia.com/en/new/terms) · [funding](https://www.luzia.com/en/blog/spanish-ai-company-luzia-closes-a-new-13-5-million-funding-round-led-by-prosus-ventures) · [La Razón](https://www.larazon.es/emergente/luzia-pivota-poner-orden-vida-whatsapp_202606306a43e35ddcb2092ca8c0bc81.html) [S]
- Instinct: [instinct.com](https://instinct.com) · [terms](https://instinct.com/terms) · [privacy](https://instinct.com/privacy) · [Quartz](https://qz.com/instinct-ai-assistant-series-b-funding-valuation-082726) [S]
- Town: [town.com](https://town.com) · [pricing](https://town.com/pricing) · [WhatsApp docs](https://www.town.com/docs/integrations/whatsapp) · [Series A](https://www.town.com/press/series-a)
- Pally: [pally.com](https://pally.com/) · [group chats](https://pally.com/group-chats) · [AI/WhatsApp](https://pally.com/ai) · [privacy](https://pally.com/privacy)
- Poke: [docs](https://poke.com/docs) · [release notes](https://poke.com/docs/release-notes) · [pricing](https://poke.com/pricing) · [TechCrunch 2026-07-24](https://techcrunch.com/2026/07/24/why-cognition-bought-poke-ai-personality-is-becoming-a-competitive-advantage/) [S]
- Martin: [trymartin.com](https://trymartin.com) · [pricing](https://trymartin.com/pricing) · [inbox docs](https://docs.trymartin.com/integrations/inbox) · [proactive drafts](https://docs.trymartin.com/background-tasks/proactive-drafts)
- Tomo: [about](https://tomo.ai/about) · [terms](https://tomo.ai/terms) · [BCV](https://baincapitalventures.com/insight/tomo-believes-in-you/)
- Lindy: [pricing](https://www.lindy.ai/pricing) · [memory](https://docs.lindy.ai/teammate/memory) · [integrations](https://docs.lindy.ai/integrations/overview)
- Fo by Wajo: [wajo.ai](https://wajo.ai) · [terms](https://wajo.ai/terms) · [TechCrunch 2026-10-06](https://techcrunch.com/2026/10/06/vinod-khosla-believes-ex-deepmind-engineers-wajo-will-win-agent-market-on-trust/) [S]
- Zapia: [zapia.com](https://zapia.com/) · [leaving WhatsApp](https://zapia.com/blog/zapia-leaves-whatsapp?lang=en) · [privacy](https://zapia.com/privacy) · [startups.com.br](https://startups.com.br/negocios/inteligencia-artificial/como-esta-a-zapia-depois-das-mudancas-nas-regras-do-whatsapp/) [S]
- Grok Bot: [launch](https://x.ai/news/introducing-grok-bot) · [docs](https://docs.x.ai/grok-bot/overview) · [approvals](https://docs.x.ai/grok-bot/approvals-security-and-privacy) · [Lee Robinson lecture post](https://x.com/leerob/status/2108650243365736855) (transcribed locally from the posted video)
- OpenAI: [Dots](https://openai.com/index/introducing-dots/) · [Dots FAQ](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs) · [release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes) · [WhatsApp transition](https://openai.com/index/chatgpt-whatsapp-transition/)
- Google: [Gemini next evolution](https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/) · [Spark help](https://support.google.com/gemini/answer/17094507)
- Meta: [Muse announcement](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) · [Muse safety](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) · [Meta AI on WhatsApp](https://www.whatsapp.com/meta-ai)
- Anthropic: [release notes](https://support.claude.com/en/articles/12138966-release-notes) · [pricing](https://claude.com/pricing)
- Family: [Ohai](https://www.ohai.ai/) · [Anna](https://www.hianna.ai/) · [Milo goodbye](https://joinmilo.substack.com/p/hellogoodbye)
