> Status: Research · 2026-10-12

# Bring-your-own-plan onboarding: who else does it, what to do with people who have no plan, and the onboarding order now that a plan is mandatory

Research input for PRD ON-0 … ON-9, [ADR-0005](../adr/0005-model-access-and-routing.md), [ADR-0015](../adr/0015-identity-and-onboarding-linkage.md), [ADR-0016](../adr/0016-agent-box-runtime.md) §3 and [open-questions](../open-questions.md) Q1 and Q16. It builds on [onboarding-research.md](onboarding-research.md) (§4–§5, "OR" below) and [chat-first-onboarding.md](chat-first-onboarding.md) ("CF" below). ADRs decide; this page recommends.

**New decision this page works from (Adarsh, 2026-10-12).** Connecting the user's **own** Claude plan (via Claude Code) or ChatGPT plan (via Codex) is **mandatory**. Nobody uses Rift without creating an account and connecting a plan. Rift's own model is used only to **guide onboarding**.

**Other constraints taken as decided:**
- WhatsApp runs on one shared Rift number, and Rift never messages first.
- Reverse OTP: the user sends a prefilled code.
- Google sign-in is required, and Calendar and Gmail are asked for up front.
- No passkeys and no web chat.
- The beta is invite-only.
- ICP: parents aged 30–50, on their phones.

**Source tags.**
- **[P]** primary: the vendor's or provider's own page, opened on 2026-10-12.
- **[S]** secondary: press, blog, directory, or a search-result summary of a page we did not open. Where sources conflict, this page says so.
- **[N]** the team's own Notion captures (via OR).
- **[U]** not documented anywhere we found.

No personal data appears here. The example codes are fictional.

---

## 0. Summary

1. **No consumer chat assistant we found requires the user to bring a Claude or ChatGPT plan.**
   - Every hosted product that accepts a plan offers a fallback: credits, an API key, or its own paid tier. Examples: Hostinger, Maritime, KiloClaw and Raycast.
   - Rift's mandate has no precedent in the consumer market. The closest precedent for a mandatory hard step before any use is Martin's paywall with no skip [N].
2. **Closest technical matches:**
   - **Hostinger Managed OpenClaw:** hosted, WhatsApp or Telegram, runs on a ChatGPT Plus or Pro plan.
   - **Cantelop:** the exact Claude pattern Rift plans. Unmodified Claude Code runs per user, the user signs in on Claude's page, and the customer's UI relays the one-time code.
   - **Maritime:** Codex `--device-auth` in a per-user VM with Telegram and WhatsApp channels, but Claude Code only with an API key.
3. **Eligible plans are narrower than "has ChatGPT".**
   - Claude Code accepts Pro, Max, Team and Enterprise. Free is not listed.
   - The Codex CLI is in Plus, Pro and Business. Free and Go get Codex only "in the desktop app, subject to rollout".
   - Many Indian parents are on **ChatGPT Go**, which OpenAI gave free for a year to Indian sign-ups from 4 Nov 2025 [S]. Their plan will not work. Rift must say so **before** asking anything.
4. **Recommended order (D): invite and plan check → Google sign-in only → connect plan → Calendar and Gmail consent → WhatsApp code.** It puts the hardest mandatory step early, while the user is on the web and motivated. It also achieves three things:
   - It keeps Google's 100-user lifetime cap from being spent on people who then fail the plan step.
   - It makes the first read run on the user's own plan, not Rift's.
   - It puts the training opt-out tip before any Google data reaches the user's model session (Q17).
   
   It changes the decided "one Google consent at sign-up" into two Google screens a minute apart. If deciders reject that, use **A′**: invite and plan check → Google with Calendar and Gmail → plan → WhatsApp.
5. **People without a plan:** say so on the first screen, explain in one line, link to the provider's own pricing page, and hold the invite for 14 days. **No trial on Rift's model.** Rift may answer questions about setup only.

---

## 1. Products closest to Rift's model

### 1.1 Comparison table

"Hosted" means the agent runs on the vendor's machines, not the user's. "Steps" counts user actions from sign-up to a working agent, where the source allows.

| Product | Who it is for | Hosted? Channels | Plans it takes | How the plan connects | Where in onboarding | If the user has no plan | Compliance posture | Steps |
|---|---|---|---|---|---|---|---|---|
| **Cantelop** | Developers who give each of their users Claude Code | Yes: a sandbox per session plus a durable workspace per user. Channel is the customer's own UI | "their own Claude subscription"; tiers not listed [P] | Backend starts the native `claude auth login`, which returns a link and an attempt id. User signs in on Claude's page and "copies the code Claude shows". **The customer's UI collects it and the backend submits it.** Attempt expires in 10 minutes. "The App never handles or exports Claude's credentials" [P] | The customer's choice; a session can exist before sign-in | "each turn fails without calling a model until they do" [P] | "This is a technical guide, not legal advice"; tells readers to review Anthropic's conditions [P] | 2 user actions (open link and sign in; paste code) [P] |
| **Maritime** | Developers hosting one agent per customer | Yes: a micro-VM per agent. Telegram (one-tap pairing), WhatsApp (pairs **the user's own phone** like WhatsApp Web), Google [P] | Codex: ChatGPT plan, an OpenAI key, or Maritime credits. **Claude Code template: `ANTHROPIC_API_KEY` required** [P] | Codex: user opens the agent's Terminal tab and runs `codex login --device-auth`, then finishes in the browser. Stored at `/data/.codex/auth.json` [P] | Optional, after deploy; works without a key on metered credits [P] | Falls back to Maritime's metered LLM [P] | Claude only through an API key, which sidesteps Anthropic's subscription rules [P] | Developer flow, not consumer |
| **Hostinger Managed OpenClaw** | Consumers and prosumers who want a hosted OpenClaw | Yes. WhatsApp (QR, linked device on the user's own number), Telegram (BotFather plus pairing code), email [P] | **ChatGPT Plus or Pro**. Claude not mentioned [P] | Dashboard → AI provider → OpenAI → "Use your ChatGPT subscription" → Connect. Open the OpenAI link, sign in, **"Copy the code shown on the OpenAI page"**, paste it into the verification field, Verify. Agent restarts; a "Connected" badge shows [P] | After purchase and deploy, in the dashboard. The 1-Click onboarding orders it **AI provider → channel → "Hi"** [P] | Default is bundled "Ready-to-use AI" credits or an API key [P] | Follows OpenClaw's public "sign in with ChatGPT" route [S Tom's Guide]; no SIWC partnership stated [U] | 9 dashboard steps for the plan connection [P]; 6 onboarding steps overall [P] |
| **KiloClaw / Kilo** | KiloClaw: hosted OpenClaw for prosumers. Kilo Code: developers | KiloClaw: a hosted VM per user; WhatsApp, Telegram, Discord, Slack [S] | ChatGPT plan through **Sign in with ChatGPT** (SIWC, launch partner) for Kilo's extensions, CLI, Cloud Agents and mobile app. KiloClaw not named [P blog]. **No Claude plan**: "your Claude Max subscription no longer works with OpenClaw or any third-party agent" since 4 Apr 2026 [P] | SIWC: sign in with OpenAI and add the plan "as a BYOK provider"; per-app usage limit set in ChatGPT settings [P] | Optional provider choice | Kilo Gateway credits at cost [P]; KiloClaw $55/month, 1-day trial [S] | SIWC partner; dropped Claude plans after Anthropic's enforcement [P] | 3–4 [S] |
| **Raycast** | Mac and Windows power users | No: local launcher | Claude or ChatGPT plan, on **any paid Raycast plan** [P] | **Local CLI login**: turn on "Local AI Subscriptions", install `claude` or `codex`, run `/login` or `codex login`, and Raycast reads the account. Prompts go "never through Raycast's servers" [P] | Settings, after purchase | Raycast credits. **At the limit, chat pauses until reset, with no automatic switch to credits** [P] | Stays inside Anthropic's terms by never hosting the CLI or touching tokens [P] | 5 [P] |
| **Conductor (desktop) / Conductor Cloud** | Developers running parallel coding agents | Desktop: local. Cloud: beta workspaces | Claude and Codex subscriptions or keys. "We do not bill or resell model usage" [P] | Bundled CLIs use the user's own login [P]. Cloud: "Add a personal subscription token or API key", or import from local [P]. A cloud-beta page says API keys only so far [S, conflicting] | Before first run (Cloud: "Finish" stays disabled until a credential is ready) [P] | Blocked; needs a subscription or key [P] | Anthropic announced Agent SDK subscription changes on 13 May and delayed them indefinitely on 15 June; users "can continue to use your Claude plan" [P] | 3–4 [P] |
| **Claude Code Channels (Anthropic)** | Claude Code users who want Telegram, Discord or iMessage | No: runs in the user's own session. Telegram, Discord and iMessage plugins | claude.ai login or a Console key [P] | First-party: the user's own CLI; the bot replies with a pairing code that the user approves in the terminal [P] | Not applicable | Not applicable | First-party | About 5 per channel [P] |
| **Boop (OSS template)** | Developers; "not a product" [P] | No: the user's Mac plus Sendblue (iMessage), Convex and ngrok | Claude Code login (Agent SDK) or Codex login [P] | Local `claude` or `codex` login [P] | Before first run | Blocked | Uses the Agent SDK on subscription auth; the Anthropic line quoted in §1.3 applies [P] | 5 steps, 5 accounts [P] |
| **Happy (slopus/happy)** | Developers driving local agents from a phone | No: the user's hardware; mobile app relays, end-to-end encrypted [P] | Claude, Codex and Grok subscriptions [P] | Local CLI login on the user's machine [P] | Before first session | Not stated [U] | Free, open source [P] | 3–4 [P] |
| **Omnara** | Teams running agents in production | Yes, or self-host. Slack, Discord, GitHub [P] | Own model keys or Omnara credits [P]. An earlier product used local Claude or Codex subscriptions [S HN] | Keys [P] | Optional | Credits [P] | — | 2–3 [P] |
| **Zed** | Developers | No | Claude Pro or Max via "Log in with Claude Code"; ChatGPT login for Codex, "not currently supported in remote projects" [S] | In-thread `/login`; vendored Claude Code adapter [S] | First thread | API key [S] | "billing, legal, and terms arrangement is directly between you and the agent provider" [S] | 1–2 [S] |
| **Cline / Roo Code** | Developers | No | Claude Code provider (local `claude` login); ChatGPT Plus or Pro via Codex OAuth; Cline can import Codex CLI credentials [S] | Local CLI or OAuth in the IDE [S] | Provider settings | API keys [S] | — | 2–3 [S] |
| **T3 Code** | Developers | No: local GUI | Whatever the local `codex` or `claude` login has [S] | Local CLI login first [S] | Before use | Blocked [S] | — | 2 [S] |
| **Warp** | Developers | No | Blog: Sign in with ChatGPT. FAQ: subscriptions not supported [S, conflicting] | SIWC [S] | — | Warp credits [S] | Conflicting | — |
| **SIWC launch partners** (Notion, Devin, Amp, Conductor, Kilo Code, Vercel and others) | Mostly developer and work tools | Mixed | **Plus and Pro** (cookbook) [P]. Free not eligible [S] | OAuth with PKCE. Identity and plan usage are separate grants; per-app weekly cap under Settings → Usage [P][S] | Varies | Partner's own plans | Hosted or paid apps must "join the waitlist" [P] | 2 (sign in; grant plan use) [P] |
| **Terragon, Sculptor, Factory, Cursor** | Developers | Terragon: cloud, now open source [S]. Others local or keys | Terragon ran Claude Code and Codex in the cloud [S]. Factory: BYOK [S]. Cursor: no subscription login found [S]. Sculptor: login method not found [U] | — | — | — | — | — |
| **Poke, Instinct, Town, Folk, Lindy** | Consumers (Rift's market) | Yes, chat-first | **None**: own models (OR §2) [N] | — | — | Free tiers and paywalls | — | 3–9 [N] |

### 1.2 Closest matches, ranked

1. **Hostinger Managed OpenClaw.** Closest product shape: a hosted personal agent for non-developers, on WhatsApp or Telegram, running on the user's ChatGPT Plus or Pro plan with a paste-the-code connect. The order also matches: **AI provider before channel**, then the user says "Hi".
   - **Differences:** the plan is optional (credits are the default); WhatsApp is the user's own number as a linked device, not a shared number; no Claude; the user has already paid Hostinger.
   - **Worth borrowing:** the ChatGPT connect runs **the opposite way to device code**. OpenAI shows a code and the user pastes it into the host. If Rift's hosted Codex can use the same route, users skip the "turn on device-code sign-in in ChatGPT security settings" step. That step is the single worst piece of friction for this ICP. **Spike it.**
2. **Cantelop.** The exact Claude mechanism ADR-0016 §3 designs: unmodified `claude auth login` per user, link out, paste the code back, a 10-minute attempt, credentials never read.
   - It is a **shipped precedent for the Q1 relay pattern, not clearance**. Cantelop itself says "not legal advice".
   - It is infrastructure, not a consumer product.
3. **Maritime.** Per-user VM, Codex `--device-auth`, and Telegram and WhatsApp channels in one product. But its Claude Code template **requires an API key**, so it gives no Claude-plan precedent.
4. **KiloClaw / Kilo.** A hosted OpenClaw plus an official SIWC partnership for the ChatGPT plan. It also shows the Claude risk: Kilo dropped Claude plans after Anthropic's 4 April 2026 enforcement.
5. **Raycast.** The cleanest consumer-grade copy and limit handling ("chat pauses until reset; no automatic switch"). It is local-only, so it never meets Anthropic's hosting rules.

**What no one does:** make the plan mandatory, link it in a phone browser for a non-technical user, or pair it with a shared-number WhatsApp agent. Rift is first on all three, so the flow below is designed from first principles and the closest analogues.

### 1.3 Provider facts that shape the flow

| Fact | Source |
|---|---|
| Claude Code accepts "Claude Pro or Max subscription", Team or Enterprise, Console, or a cloud provider. Free is not listed | [P Claude Code authentication](https://code.claude.com/docs/en/authentication) |
| When the browser cannot reach Claude Code's local callback (containers, SSH), "your browser shows a login code… paste it into the terminal". In a hosted box this is **always** the path | [P same] |
| Hosting Claude Code needs the Commercial Terms, an unmodified binary, and no "pay for, resell, or intermediate Claude usage on their end users' behalf". "developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in… must complete through Anthropic's own flow". This "does not… prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code" | [P Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| Trademark: you may say a product "runs Claude Code", but you must not use the names or logos "in a way that suggests Anthropic built, endorses, or is partnered with your product" | [P same] |
| Codex device code: "Enable it first", in ChatGPT security settings (personal) or workspace permissions (admins). Then a link plus a one-time code. Tokens sit in `auth.json` and refresh automatically | [P Codex auth](https://learn.chatgpt.com/docs/auth) |
| Codex CLI is in **Plus ($20), Pro (from $100), Business**. Free and Go ($8): "GPT-6 Luna at Standard speed in the desktop app, subject to rollout" only | [P Codex pricing](https://learn.chatgpt.com/docs/pricing.md) |
| SIWC: identity and plan usage are separate grants; "Eligible ChatGPT Plus and Pro users"; "If you're building a paid or remotely hosted app, join the waitlist" | [P cookbook](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) |
| **Conflict:** platform-constraints §5 cites OpenAI's help centre as saying Go, Plus and Pro can use their plan in other apps [S, page returns 403]. The cookbook [P] and SmartScope [S] say Plus and Pro | Recheck before writing copy |
| ChatGPT Go was free for 12 months for Indian users signing up from 4 Nov 2025 [S]. Many Indian ICP users may have Go, possibly expiring from Nov 2026 | [S Yahoo/Outlook Business] |
| Claude Pro in India: about ₹1,999–2,399/month [S, sources conflict]. Singapore: local price not found; US $20 [S] | Link to the provider pages; never quote prices |
| Two separate Anthropic events: third-party harness enforcement from 4 Apr 2026, quoted by Kilo as covering "OpenClaw or any third-party agent" [P Kilo]; Agent SDK subscription changes announced 13 May and delayed 15 June [P Conductor] | Rift drives the **CLI**, not the Agent SDK (ADR-0016 §2a), so the 13 May change may not apply directly. The 4 April enforcement against third-party agents **may** apply. Rift's only basis is the hosted-unmodified-binary carve-out, and whether Rift's orchestration is covered is **Q1(b), still open**. This row gives no assurance |

---

## 2. People without an eligible plan

### 2.1 Options considered

| Option | For | Against | Verdict |
|---|---|---|---|
| **Explain and link to buy** (Claude pricing page, ChatGPT pricing page) | Honest; the user buys directly from the provider, so Rift never pays, resells or intermediates usage | A US$20/month-class purchase before seeing any value; parents may stop here | **Yes**, as the main path |
| **Hold the invite** ("save my place", 14 days) | Turns a hard stop into a pause; keeps the beta slot | Slot sits idle | **Yes** |
| **Email reminder** (opt-in on the no-plan screen) | The only reach-back channel before WhatsApp; Rift must not message first | Needs an email before Google | **Yes**, one reminder at day 7, then stop |
| **Short guided trial on Rift's model** | Shows value before payment | Breaks the mandate ("no ongoing use without a plan"); real value needs Google data plus the agent, so a demo on Rift's small model would underperform and mislead; costs Rift (Q2) | **No** |
| **Rift pays for a starter plan or gifts Claude Pro** | Removes friction | Anthropic forbids a host to "pay for… Claude usage on their end users' behalf" [P]; reselling ChatGPT is not offered | **No** |
| **Static preview** (a scripted example chat on the no-plan screen, no model) | Shows what Rift does at no cost or risk | Not personalised | **Yes**, small |
| **Waitlist for "Rift without a plan"** | Measures demand for a Rift-paid tier (Q2, DEC-5) | Promises nothing | **Yes**, one checkbox |

### 2.2 Recommendation

1. **Ask about the plan on the invite screen, before any sign-in.** One question with chips:
   - Claude Pro or Max
   - ChatGPT Plus or Pro (work plans via a small link; see §4.1)
   - ChatGPT Go or Free
   - None or not sure
   
   It is self-declared; the box verifies the plan later (`auth/status` returns the plan type, ADR-0016 §3).
2. **"ChatGPT Go or Free" and "None" lead to the no-plan screen (S1b):**
   - what Rift needs and why, in one line;
   - two plain text links to the providers' own pricing pages (no logos, no "partner" wording);
   - a note that the plan's limits are shared with the user's own use;
   - "Save my place" with an optional email;
   - "Tell me if Rift ever works without a plan".
3. **Not sure:** a two-line helper: "Open the ChatGPT or Claude app → Settings → your plan name is shown at the top." Then the same chips. *(Exact menu paths: [U]; check on device.)*
4. **After a provider rejects the plan** (the box reports Free or Go, or no Codex access), show S1b with "Your account is on ChatGPT Go, which doesn't include what Rift needs". Never say "your plan is wrong".
5. **Households:** each adult who uses Rift needs their own plan. Sharing a login breaks provider terms ([U] for exact clauses; check before copy). Say so on the household-invite screen (ADR-0015 §5). This is a real cost barrier for the family ICP. Founders should see it with Q2.
6. **Later loss of plan** (cancelled, downgraded, signed out) follows the Raycast precedent [P]:
   - pause agent turns;
   - reminders and routines already confirmed stay **queued, not run**;
   - one reconnect link;
   - no automatic switch to Rift's model.
   
   This answers Q16 under the mandate. Option: let **pure reminder delivery** (no model call) keep firing for 7 days so a family doesn't miss school pickup. That is the founders' call.

---

## 3. Onboarding order now that the plan is mandatory

### 3.1 The candidates

- **A. Web:** invite → Google (sign-in + Calendar + Gmail) → plan → WhatsApp code.
- **A′.** A with a self-declared plan check on the invite screen.
- **B. Web:** invite → plan → Google → WhatsApp.
- **C. WhatsApp first:** message the number → Rift (onboarding model) sends a link → web: Google + plan → back to chat.
- **D. Web:** invite + plan check → Google **sign-in only** → plan → Calendar + Gmail consent → WhatsApp code. Sign-in alone uses non-sensitive scopes (OR §7 item 6).

### 3.2 What each step costs the user (phone, ICP)

| Step | Friction | Notes |
|---|---|---|
| Invite + plan chips | Low | One tap (link carries the code) plus one chip |
| Google sign-in only | Low | One tap; account picker; no warning screen |
| Calendar + Gmail consent | Medium–high | Google's "unverified app" screen plus granular ticks (OR §3 rows 3–5) |
| **Connect Claude** | **High** | Leave Rift → claude.ai sign-in (email code or Google) → authorise → **copy a code** → back to Rift → paste. Spike: does the link open the Claude app instead of the browser on iOS or Android, and is the code still shown? |
| **Connect ChatGPT, device code** | **Highest** | First **find and turn on** "device code" in ChatGPT security settings, then open the link, sign in, and type or paste the code. Spike: can the toggle be found in the mobile app or mobile web? |
| Connect ChatGPT, Hostinger-style paste | High | Same as Claude if the route works for hosted Codex (spike; §1.2) |
| WhatsApp code | Low | One tap, press send (OR §4) |

### 3.3 Comparison

| Criterion | A / A′ | B | C | **D** |
|---|---|---|---|---|
| Hardest step | Third (after Google) | First | After moving to the web, on a phone | Third, after one easy tap |
| Account anchor before the plan step | Google account | **None**: needs a pending record keyed to the invite, with no email to reach the user unless they typed one | WhatsApp number | Google account |
| Box provisioned for people who then leave | Yes, at the plan step | Yes, at the first step (the most abandoned) | Yes, at the plan step | Yes, at the plan step. Each `plan_pending` box takes one included Maritime slot (20 on Starter); slots bought beyond the included count stay billed to the end of the cycle |
| Reach-back if the user stops at the plan step | Email (from Google) | Only if they typed an email | Reply-only in chat when they next message | Email (from Google) |
| **Google's 100-user lifetime cap** (unverified Gmail and Calendar) | **Spent on users who then fail the plan step** (A′ reduces this) | Protected | Protected until the link | **Protected**: restricted scopes are asked only after the plan works |
| **Who pays for the first read** | Rift's model if the read starts before the plan (OR §7 item 4), which now **breaks the mandate**; otherwise it waits | User's plan | User's plan | **User's plan**, in their box |
| Training opt-out tip before Google data enters the user's session (Q17) | No: Google comes first | Yes | Yes | **Yes** |
| Matches decided Google consent ("Calendar + Gmail at sign-up", ADR-0009 §2) | **Yes** | Yes | Partly | **Partly**: still in sign-up, but a separate screen after the plan |
| Device switching | Web throughout, then WhatsApp | Same | Worst: chat → browser → provider → browser → chat on one phone | Web throughout, then WhatsApp |
| Matches ADR-0016 §3 (plan connect starts from WhatsApp) | No | No | Yes | No (needs an ADR amendment; §5) |
| Competitor precedent | Town/Fo-style mail-first [N] | Hostinger: provider before channel [P]; Conductor Cloud: "Finish" gated on a credential [P] | Folk/Luzia chat-first [N] | Hostinger order + Poke-style web setup before chat [N] |
| Time to first value | Value lands in WhatsApp after the plan (the read waits for it) | Same | Chat in 1 tap, but nothing useful until plan + Google | Read starts the moment Calendar is granted; results wait in WhatsApp |
| Risk: the first read uses up the user's plan window | Same in all orders that run the read on the user's plan | Same | Same | Same. A 90-day Calendar + Gmail read could hit a Pro user's 5-hour limit, so the first thing they see would be "limit reached". Cap the read (see §4.1 step 5) |

### 3.4 Best-practice evidence on ordering

- **Ask for a permission or commitment when its purpose is clear, and explain why** ([NN/g permission requests](https://www.nngroup.com/articles/permission-requests/), OR §3 row 7). The plan step is the purpose of the whole sign-up, so the "why" is easy to state up front.
- **Delaying account creation helps when value can come first** ([Baymard](https://baymard.com/blog/delayed-account-creation), OR §3 row 8). Under the mandate no value is possible before the plan, so delay only moves the drop-off later, after the user has invested more and Rift has spent Google cap and model cost on them. **Fail fast on eligibility, then remove every other step from in front of the plan.**
- **Keep onboarding short and teach in context** ([NN/g mobile onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/)): no tour; one job per screen.
- **Endowed progress:** cards shown as already partly done were completed more often: 34% vs 19% in a car-wash field study (Nunes & Drèze 2006, JCR 32(4); [Wharton summary](https://knowledge.wharton.upenn.edu/?p=5630) [S]). **Goal gradient:** effort rises as the goal nears ([Kivetz, Urminsky & Zheng 2006, JMR 43(1)](https://business.columbia.edu/faculty/research/goal-gradient-hypothesis-resurrected-purchase-acceleration-illusionary-goal) [S]).
  - Rift application: show a 4-step progress bar with step 1 already ticked by the invite.
  - Put the easy Google tap before the plan, so the plan step starts at "2 of 4".
  - Put the WhatsApp step last, as the reward.
- **Sunk cost or commitment as a reason to put the hard step last:** we found no product-onboarding study that supports it, and the Appcues and Userpilot material we found argues for removing friction, not sequencing it [S]. With a mandatory step, putting it last mostly creates more half-finished accounts to clean up (CF §4).
- **Competitors with a mandatory hard step put it early:** Martin's paywall before chat [N]; Conductor Cloud's disabled "Finish" until a credential exists [P]; Hostinger's provider step before channels [P]. Products with optional hard steps put them late (Poke's price screen, Lindy's skippable Google [N]).

### 3.5 Recommendation

**Use D.** A′ is the fallback if deciders want to keep a single Google consent screen. Keep **C as an entry point only**: a WhatsApp-first person is sent into the same web flow, resuming at step 2, with WhatsApp already verified.

Why D:
1. It is the only order that meets all three:
   - no Google restricted-scope grant is spent on people who fail the plan step;
   - the first read runs on the user's plan;
   - the opt-out tip comes before Google data.
2. The hardest step comes after exactly one easy tap, at "step 2 of 4", with an email already available for one resume reminder.
3. The extra Google screen costs little: the user is already signed in, so it is one consent screen with no account picker.

**What D changes:** "Continue with Google" at sign-up becomes sign-in only. Calendar + Gmail come one screen after the plan, still inside sign-up and still before any chat. If the plan step fails, no sensitive scope was ever asked.

**Desktop help.** Plan connection is easier on a computer. On the plan screen, offer a quiet "Easier on a computer? Email me a link" that sends a signed resume link to the Google email.

---

## 4. Recommended flow (D)

### 4.1 Step by step

1. **S1 Invite + plan check.**
   - The invite link prefills the code; the server reserves the invite.
   - Chips: Claude Pro/Max · ChatGPT Plus/Pro · ChatGPT Go or Free · None or not sure. A small link reads "Work plan (Claude Team, ChatGPT Business)?". It explains that an admin may need to allow it (for example, ChatGPT device code for workspaces is turned on by admins [P]) and that family data would then pass through an employer workspace.
   - Progress bar: "1 of 4 ✓".
2. **S1b No plan yet** (Go, Free or none): explain, provider links, "Save my place" (optional email, 14-day hold), static preview, "tell me if Rift works without a plan". No account is created. Nothing else is stored unless an email is given.
3. **S2 Sign in with Google** (sign-in only; non-sensitive): Google account picker, then back.
   - The server rechecks the invite; a non-invited Google account gets revoke and the waitlist (ADR-0015 §3).
   - The account is created in state `plan_pending`.
4. **S6 Connect your plan** (2 of 4), with the provider preselected from S1.
   - The box manager creates the user's workspace and box here, not earlier.
   - Shows a one-line training opt-out tip (Q17).
   - **Claude:** "Open Claude's sign-in page" → the user signs in on Claude's page → copies the code → pastes it on the **box-served page** (ADR-0016 §3 alternative; Q1). The attempt expires in 10 minutes and shows a "Start again" state (Cantelop's TTL [P]).
   - **ChatGPT:** if the Hostinger-style paste works in the spike, same pattern as Claude. Otherwise device code: S6a "Turn on device-code sign-in first" with three illustrated steps → code with Copy → "Waiting for you to approve…" → updates by itself.
   - **Verify:** the box reports signed in plus plan type. Ineligible → S1b with the specific reason. Error or expired → retry, or switch provider.
5. **S3 Calendar + Gmail** (3 of 4): priming (OR S2 copy, including the unverified-app note) → Google consent with incremental auth and `include_granted_scopes=true` → partial-grant matrix (OR §4.4).
   - The first read starts **in the user's box on their plan**, with a budget sized to fit well inside one Claude Pro or ChatGPT Plus usage window:
     - Calendar first;
     - then Gmail metadata;
     - then at most N message bodies (carries over the cap from OR §7 item 4).
   - M1 spike: measure the tokens and the share of the Pro window that a first read uses.
   - The account state becomes `pending_whatsapp`.
6. **S4 Say hi on WhatsApp** (4 of 4): wa.me link with the prefilled 8-character code (OR S4).
   - The inbound message binds the number.
   - The account is **complete**. The welcome plus first-read results arrive in chat.
7. **In chat:** first-read facts to confirm, then 1–2 routine proposals (unchanged from OR §4.4).

**Web screens before WhatsApp:**
- Best case: S1, S2 plus Google, S6, the provider page, S3 plus Google, S4. That is about 7 screens and 8–10 taps.
- Device-code case: one more screen.
- Poke has 9 [N].

### 4.2 Flowchart

```mermaid
flowchart TD
  start["Invite link opens Rift sign-up"] --> inv{"Invite valid?"}
  inv -->|"No"| wl["Waitlist page. Nothing stored"]
  inv -->|"Yes"| elig["Which AI plan do you have? Step 1 of 4"]
  elig -->|"Claude Pro or Max"| gsign["Continue with Google: sign-in only"]
  elig -->|"ChatGPT Plus or Pro"| gsign
  elig -->|"ChatGPT Go or Free, none, or not sure"| noplan["No plan yet: what Rift needs, provider pricing links, static preview"]
  noplan -->|"Save my place"| hold["Invite held 14 days. One optional email reminder"]
  noplan -->|"I have a plan now"| elig
  hold --> elig
  gsign -->|"Cancelled"| elig
  gsign -->|"Signed in, invite rechecked"| plan["Connect your plan. Step 2 of 4. Training opt-out tip"]
  plan -->|"Claude"| cl["Sign in on Claude's page, copy the code, paste it on the box page"]
  plan -->|"ChatGPT"| gp["Sign in on OpenAI's page. Code paste or device code"]
  cl --> chk{"Box reports signed in with an eligible plan?"}
  gp --> chk
  chk -->|"Expired or failed"| plan
  chk -->|"Plan not eligible"| noplan
  chk -->|"User leaves"| pend["Started, no plan. Email resume link at 24 h and 72 h, then stop"]
  pend -->|"Opens resume link"| plan
  chk -->|"Yes"| gdata["Calendar and Gmail consent with priming. Step 3 of 4"]
  gdata -->|"Granted, maybe partial"| read["First read starts in the user's box on their plan"]
  gdata -->|"Declined"| noread["No read. Short questions later in chat"]
  read --> wa["Say hi on WhatsApp with the prefilled code. Step 4 of 4"]
  noread --> wa
  wa -->|"Code arrives"| done["Number bound. Account complete. Welcome and first results in WhatsApp"]
  wa -->|"Never sent"| em["Resume email only. Rift never messages first"]
  em --> wa
  inbound["Someone messages the Rift number"] --> gate{"Allowlisted number or valid invite code?"}
  gate -->|"No"| once["One fixed waitlist reply"]
  gate -->|"Yes, account incomplete"| guide["Setup guide on Rift's onboarding model. No tasks. One resume link"]
  guide -->|"Taps link"| resume{"Where did they stop?"}
  resume -->|"No account yet"| elig
  resume -->|"No plan"| plan
  resume -->|"No Calendar or Gmail decision"| gdata
  gate -->|"Yes, account complete"| chat["Normal chat on the user's plan"]
```

### 4.3 Screen list deltas vs OR §5

| OR screen | Change |
|---|---|
| S1 Landing / invite | **Add** plan chips and a 4-step progress bar. **Remove** "Start on WhatsApp instead" as a peer action; keep it as a small link that leads into the same flow |
| **S1b No plan yet** (new) | What is needed and why; provider pricing links (text only); "Save my place" plus optional email; static preview chat; "Tell me if Rift works without a plan". States: Go detected later by the box; email saved; hold expired |
| S2 Sign-up priming | **Becomes sign-in only** ("Sign in so you can come back to Rift later"). No data scopes, no unverified-app note (it moves to S3) |
| S3 Google result | **Becomes "Calendar and email"**: priming plus consent plus result, shown **after** S6. Unverified-app note moves here |
| S4 WhatsApp verify | Unchanged; becomes step 4 of 4. Copy adds "Your first summary is being prepared" |
| S5 Google connect (B) | WhatsApp-first users resume at S1 chips → S2 → S6 → S3; S4 is skipped (number already verified) |
| **S6 Connect AI plan** | **Moves into the sign-up path, mandatory, no skip.** Remove "You can skip — Rift still works". Provider preselected from S1. "Easier on a computer? Email me a link". States: waiting; code expired (10 min); wrong code; plan not eligible → S1b; provider down → "Try again in a few minutes"; switch provider |
| **S6a Turn on device-code sign-in** (new, ChatGPT only, only if the paste route fails the spike) | Three illustrated steps, "I've turned it on" button |
| **S6b Paste your Claude code** (new; served by the box per Q1) | One paste field with `autocomplete="one-time-code"`, a Paste button, 10-minute timer; never a WhatsApp field (ADR-0015 §7) |
| S7 First-run read | Runs on the user's plan; adds a line naming the plan in use ("Using your Claude plan") |
| S8 Home | Connection strip adds **AI plan health** (connected / at limit until a time / signed out → Reconnect) |
| S9 Connections | AI plan row: provider, plan type, last check, Reconnect, Switch provider. Removing the plan warns: "Rift stops working until you connect a plan" |
| S13 Sign-in | Unchanged |

### 4.4 Copy for the key screens

Sentence case, no jargon, no "Sign in with Claude" buttons. Wording follows Anthropic's trademark rule (§1.3) and its statement that it does not offer Claude.ai login to third parties.

*Update 2026-10-12 (portal redesign, tech lead's call):* the step-2 rows now show the providers' official marks from their own press kits (Anthropic symbol, OpenAI Blossom), unaltered on a neutral tile, beside the product named in words ("Claude by Anthropic", "ChatGPT by OpenAI"). No partner or "official" wording; a "Good to know" note says Rift isn't made by or affiliated with either company. Re-check against both brand pages before launch.

**S1 Invite + plan check**
> **Rift runs on your own AI plan**
> Rift uses your Claude or ChatGPT plan to do its work, so you'll need one of these to start. Which do you have?
> [Claude Pro or Max] [ChatGPT Plus or Pro] [ChatGPT Go or Free] [None / not sure]
> *Using a work plan? Your admin may need to allow it.*
> *Step 1 of 4 ✓ Invite accepted*

**S1b No plan yet**
> **You'll need Claude Pro or ChatGPT Plus first**
> Rift does its work on your own AI plan. The free plans, and ChatGPT Go, don't include what Rift needs.
> Plans are bought from the providers directly: Claude plans · ChatGPT plans *(text links to their pricing pages)*
> Rift shares your plan's limits with your own use of Claude or ChatGPT.
> [Save my place for 14 days] · Email me a reminder (optional) · Tell me if Rift ever works without a plan

**S2 Sign in**
> **Sign in with Google**
> This is how you'll get back into Rift later. We'll ask about your calendar and email separately, after your AI plan is connected.
> [Continue with Google]

**S6 Connect your plan (Claude)**
> **Connect your Claude plan** · Step 2 of 4
> You'll sign in on Claude's own page. Rift never sees your password.
> 1. Tap the button and sign in to Claude.
> 2. Claude shows you a code. Copy it.
> 3. Come back here and paste it.
> [Open Claude's sign-in page]
> *Tip: in Claude's settings you can turn off "help improve Claude" if you don't want your chats used for training.* *(exact label: check on device)*
> Easier on a computer? Email me a link

**S6 Connect your plan (ChatGPT, device-code fallback)**
> **Connect your ChatGPT plan** · Step 2 of 4
> First, allow sign-in with a code in ChatGPT: Settings → Security → turn on code sign-in. *(exact labels: check on device)*
> [I've turned it on]
> Then enter this code on OpenAI's page: **R3VN-8HJD** [Copy] [Open OpenAI's page]
> Waiting for you to approve…

**S6 result**
> ✓ **Connected to your Claude Pro plan.** Rift will use it from now on.
> *or* **This account is on ChatGPT Go, which doesn't include what Rift needs.** [See your options]

**S3 Calendar and email** (unchanged from OR S2 copy, plus:)
> Step 3 of 4 · Your AI plan will read these to prepare your first summary.

**S4 WhatsApp**
> **Last step: say hi to Rift on WhatsApp** · Step 4 of 4
> We'll fill in the message. Just press send. Your first summary is being prepared.
> [Open WhatsApp]
> *Rift only messages you after you message it.*

**Resume email (24 h, then 72 h, then stop)**
> Subject: Your Rift setup is waiting
> You're one step from finishing: connect your Claude or ChatGPT plan. [Continue setup] (link valid 15 minutes from opening; ask for a new one any time). Don't want these emails? [Stop reminders]

### 4.5 What an incomplete user experiences on WhatsApp

This applies to anyone who messages the Rift number while their account is incomplete: a WhatsApp-first arrival, someone who got a forwarded link, or someone who stopped before the plan step. The gateway admits them by allowlisted number or invite code (CF §3). Rift then answers **on its onboarding model in the control plane, never in a box and never with Claude Code on Rift's key**, as a **setup guide only**:

- **Can do:** explain what Rift is and why a plan is needed; say which plans work; help with "where do I find my plan?" and "what is device code?"; send a fresh signed link to the exact step they stopped at; handle "delete my data" and STOP (CF §5).
- **Cannot do:** reminders, lists, notes, drafting, web lookups, memory, or groups. A request for a task gets one line plus the link: "I can do that as soon as your plan is connected. Here's where you left off: [link]".
- **Limits:** about 20 messages a day. One unprompted mention of the link per conversation, always inside a reply. No standalone nudges (CF §2.3). Data deletion follows CF §4.
- **Example first reply** (invited, no account yet):
  > Hi, I'm Rift. I run on your own Claude or ChatGPT plan (Claude Pro or ChatGPT Plus and up), so setup takes about 3 minutes in your browser: [Finish setup]. Questions about it? Ask me here. Reply "delete my data" any time.
- **Example reply to a task request:**
  > I'll set that reminder once your plan is connected. You stopped at "Connect your plan": [Continue]. It takes about a minute.

---

## 5. Conflicts with existing docs (not edited here)

1. **CF §2.1 capability list** lets `pending_google` users have reminders, lists, notes, memory and drafting on Rift's model. Under the mandate this becomes **setup guidance only** (§4.5). CF §2.2 caps and the 14-day window need rewriting to match.
2. **OR §4.4–4.5 and S6:** "AI plan connection in chat after the first useful result"; "AI plan not connected → Rift keeps working on its onboarding model"; S6 "You can skip — Rift still works". All are superseded: the plan is mandatory and comes before the first read.
3. **OR §4.1 path A / ADR-0015 §2a:** "the first read starts immediately" after Google and runs on Rift's model (OR §7 item 4). Under D the first read starts after the plan, on the user's plan. ADR-0015 §2a's single-consent Google step becomes sign-in, then data consent after the plan.
4. **ADR-0016 §3** starts plan connection from WhatsApp ("U picks Connect Claude" in chat, with a signed link). D starts it from the web sign-up, so the box must be provisioned during sign-up. Abandoned attempts cost a Maritime slot for the cycle ([box-substrate-alternatives](box-substrate-alternatives.md)). Reap boxes for `plan_pending` accounts after 14 days.
5. **ADR-0016 §3 last paragraph and Q16:** "Before connecting, the user chats on the onboarding model" and "answers on the onboarding model" after sign-out. Both conflict with the mandate. The proposed Q16 answer is in §2.2 item 6.
6. **ADR-0016 §4.7 groups:** a non-Rift member or one with no plan gets answers on the Rift-keyed model. The mandate's "Rift's own model only guides onboarding" would remove that. The founders should decide whether group answers count as onboarding.
7. **ADR-0005 / open-questions "Decided" list:** "Automations… run on the user's own plan, with Rift's small model as fallback". The fallback no longer exists except for onboarding guidance and internal plumbing (classification, redaction). Say which internal model uses remain allowed.
8. **platform-constraints §5** says Go can use its plan in other apps [S], while the SIWC cookbook says Plus and Pro [P]. Settle this before S1 copy ships.

## 6. Open points for the deciders

1. **Q1 still blocks the Claude path.** Cantelop shows the relay pattern is shipped, but that is not Anthropic's approval. Ask Anthropic (sales contact on the legal page) about the box-served paste page specifically. Also ask whether onboarding copy may say "runs Claude Code".
2. **Hosted Codex:** device-code in a hosted box (Maritime does it [P]) versus the SIWC waitlist for "paid or remotely hosted" apps [P]. Join the waitlist now. SIWC would also remove the device-code toggle.
3. **Spikes (M1):**
   - Hostinger-style code paste for hosted Codex.
   - Whether Claude and ChatGPT links open the native apps on iOS or Android and still show a code.
   - Whether the ChatGPT device-code toggle can be found on mobile.
   - Time to connect on a mid-range Android phone.
4. **D vs A′:** accept two Google screens (protects the cap and puts the first read on the user's plan) or keep one consent (decided earlier).
5. **Household cost:** every adult needs a plan. Is that acceptable for wave 1, or should invites go to households where both adults already pay?
6. **Go users in India:** measure how many invitees self-declare Go or Free on S1. This is the main risk to wave-1 conversion in India.
7. **Reminders after a plan lapses:** pure delivery for 7 days, or a full pause (§2.2 item 6).
8. **What "Rift's model only guides onboarding" covers.** This page reads it as excluding a first-run read on Rift's model. If the deciders count the first read as onboarding, A′ with the read on Rift's model (capped) becomes viable again, and the cap and opt-out arguments for D carry less weight.

## Sources

Opened on 2026-10-12 [P] unless tagged.

- **Anthropic [P]:**
  - [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
  - [Claude Code authentication](https://code.claude.com/docs/en/authentication)
  - [Claude Code channels](https://code.claude.com/docs/en/channels)
- **OpenAI [P]:**
  - [Codex authentication](https://learn.chatgpt.com/docs/auth)
  - [Codex pricing](https://learn.chatgpt.com/docs/pricing.md)
  - [Sign in with ChatGPT cookbook](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)
  - [Help centre: plan in other apps](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites) [S: HTTP 403]
- **Cantelop [P]:** [Claude Code guide](https://cantelop.com/guides/claude-code)
- **Maritime [P]:**
  - [How it works](https://maritime.sh/docs/how-it-works)
  - [Full docs](https://maritime.sh/llms-full.txt) (Codex template, channels)
- **Hostinger [P]:**
  - [Use your ChatGPT subscription in Managed OpenClaw](https://www.hostinger.com/support/?p=13898)
  - [1-Click OpenClaw setup](https://www.hostinger.com/support/what-is-1-click-openclaw-and-how-to-set-it-up/)
  - [S] [Tom's Guide on OpenClaw ChatGPT sign-in](https://www.tomsguide.com/ai/i-followed-sam-altmans-tip-and-signed-into-openclaw-with-my-chatgpt-account-heres-what-happened) (article body not retrieved)
- **Kilo:**
  - [P] [Sign in with ChatGPT (2026-09-29)](https://blog.kilo.ai/p/sign-in-with-chatgpt)
  - [P] [Claude-pocalypse](https://kilo.ai/claude-pocalypse)
  - [S] [KiloClaw docs](https://kilo.ai/docs/automate/kiloclaw)
  - [S] [Kilo ChatGPT Plus/Pro provider](https://kilo.ai/docs/ai-providers/openai-chatgpt-plus-pro)
- **Raycast [P]:**
  - [Pricing change (2026-09-10)](https://www.raycast.com/blog/changing-how-raycast-ai-is-priced)
  - [Bring your own subscription](https://manual.raycast.com/ai/bring-your-own-subscription)
- **Conductor:**
  - [P] [Harnesses](https://www.conductor.build/docs/reference/harnesses)
  - [P] [Claude subscription update](https://conductor.build/blog/claude-subscription-update)
  - [P] [Cloud getting started](https://www.conductor.build/docs/cloud-beta/getting-started)
  - [S] [Cloud beta overview](https://www.conductor.build/docs/cloud-beta)
- **Other products:**
  - [P] [Happy](https://happy.engineering)
  - [P] [Omnara](https://www.omnara.com)
  - [S] [Omnara launch HN summary](https://mewayz.com/sc/blog/launch-hn-omnara-yc-s25-run-claude-code-and-codex-from-anywhere)
  - [P] [Boop README](https://github.com/raroque/boop-agent)
- **Search summaries [S]:**
  - [Zed external agents](https://zed.dev/docs/ai/external-agents)
  - [Cline Claude Code provider](https://docs.cline.bot/provider-config/claude-code)
  - [Roo Code Claude Code](https://docs.roocode.com/providers/claude-code)
  - [T3 Code quickstart](https://www.mintlify.com/pingdotgg/t3code/quickstart)
  - [Warp FAQ](https://docs.warp.dev/agents/getting-started/faqs/)
  - [Warp SIWC blog](https://www.warp.dev/blog/sign-in-to-warp-with-chatgpt)
  - [SmartScope SIWC partners](https://smartscope.blog/en/blog/sign-in-with-chatgpt-partner-apps-2026/)
  - [Terragon OSS listing](https://skillsindex.dev/tools/terragon-labs-terragon-oss/)
  - [Factory BYOK guide](https://docs.gmicloud.ai/coding-tools/factory.md)
- **Market [S]:**
  - [ChatGPT Go free for a year in India](https://www.outlookbusiness.com/artificial-intelligence/openai-offers-free-one-year-chatgpt-go-access-in-india-starting-november-4)
  - [Claude India pricing](https://www.freepressjournal.in/tech/anthropic-introduces-indian-prices-for-claude-ai-subscriptions-heres-how-much-it-costs)
  - [Codex plans by tier](https://www.developersdigest.tech/blog/codex-usage-limits-pricing-2026)
- **Ordering evidence:**
  - [P via OR, 2026-10-11] [NN/g permission requests](https://www.nngroup.com/articles/permission-requests/)
  - [P via OR, 2026-10-11] [NN/g mobile onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/)
  - [P via OR, 2026-10-11] [Baymard delayed account creation](https://baymard.com/blog/delayed-account-creation)
  - [S] [Kivetz, Urminsky & Zheng 2006](https://business.columbia.edu/faculty/research/goal-gradient-hypothesis-resurrected-purchase-acceleration-illusionary-goal)
  - [S] Nunes & Drèze 2006, endowed progress ([Wharton summary](https://knowledge.wharton.upenn.edu/?p=5630))
- **Team captures [N]:** Agent Flow Maps, Agent Onboarding Flows (via [onboarding-research.md](onboarding-research.md))
