# Naming: what Rift calls things, for users and in code

> Status: Research · 2026-10-12

> Owner: Adarsh (tech); product names need Shaurya's sign-off and a `DEC-##`. Benchmark user: a 45-year-old parent in Singapore or India, on WhatsApp, who has never set up "AI" (PRD §3). Tags as in [competitors.md](competitors.md): **[V]** vendor page, **[S]** secondary or search summary, **Unknown** not found. Companion to [updates-and-pages.md](updates-and-pages.md).

## Summary: the glossary

**Users see eleven words.** Everything else is internal. Rift speaks as "I" in chat, so most copy needs no product nouns at all.

| User-facing | Internal (code, DB, docs) | One line |
|---|---|---|
| **Routine** | `routine` (instance), `template` (ready-made definition), `automation` (any unattended run) | Something Rift does for you on a schedule or when something happens |
| **Reminder** | `reminder` | A message at a time you chose, with your words |
| **List** · **Note** | `list` / `list_item` · `note` | A shopping or to-do list · something you asked Rift to keep |
| **Update** (a routine's message); routine names may say *brief* | `ResultDoc` in `routine_runs.result`, outcome `result` | What a routine sends you |
| **Page** | `page` | A private web page Rift makes so you can read or share something properly |
| **What I know about you** (chat) · *What Rift knows* (portal) | `memory`, `fact`, `procedure` | The facts Rift remembers, each with its source |
| **Asks you first** · **Always OK for …** · **Permissions** (portal) | `approval_request`, `grant`, `capability` | Rift checks before anything reaches other people |
| **Do it** · **Draft for me** · **Just tell me** | `mode`: `do_it` · `draft_for_me` · `just_tell_me` | How much a routine may do without you |
| **Household** | `household` | The adults who share kids, schedules and tasks with you |
| **Connections** ("connect your Google account") | `connector` (type), `connected_account` (yours) | Accounts and apps Rift can read or use |
| **Your AI plan** ("your Claude or ChatGPT plan") | `ai_plan` | The Claude or ChatGPT plan Rift runs on |

**Never shown to users:** tool, skill, MCP, toolhost, box, workspace, turn, grant, manifest, capability, automation, template, connector, integration, artifact, agent, cron, OAuth, token (PRD §3 bans "cron", "CLI", "OAuth").

---

## 1. What others call each concept

| Concept | What others call it |
|---|---|
| **Recurring automation** | *Routine*: Town [V](https://www.town.com/docs/routines), Alexa+ [S](https://digprjsurvey.amazon.com/csad/help/node/TR10VgRL0uV9H384FM). *Recipe*: Poke (a shareable setup bundle, not the automation itself) [V](https://poke.com/docs/creating-recipes); automations [S]. *Task / Scheduled*: ChatGPT [S](https://help.openai.com/en/articles/10291617-tasks-in-chatgpt). *Scheduled task*: Claude [V](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork). *Scheduled action*: Gemini [S](https://blog.google/products/gemini/scheduled-actions-gemini-app/). *Agent*: Oasis [V](https://joinoasis.com/templates), Lindy [S](https://docs.lindy.ai/fundamentals/lindy-101/templates), Zapier Agents [S](https://help.zapier.com/hc/en-us/articles/24593355420429), Notion *Custom Agent* [V](https://www.notion.com/help/custom-agent). *Automation*: Apple Shortcuts (not checked this round). *Background tasks / briefings*: Martin [V](https://docs.trymartin.com/background-tasks/briefings). *Tasks*: Meta AI on WhatsApp (beta) [S](https://wabetainfo.com/whatsapp-beta-for-android-2-25-9-14-whats-new/). Instinct: Unknown |
| **Reminder** | *Reminders* almost everywhere: Apple, Alexa, Martin [V](https://docs.trymartin.com), Poke [S](https://blog.saner.ai/poke-reviews/), Zapia ("recordatorios") [S](https://www.a24.com/trends/si-usas-whatsapp-este-asistente-ia-te-puede-facilitar-la-vida-programa-mensajes-y-transcribe-audios-n1413704), Meta AI [S]. Town turns a reminder into a calendar event ([competitors.md](competitors.md)) |
| **Integrations** | *Apps*: ChatGPT (renamed from "connectors" on 17 Dec 2025) [S](https://help.openai.com/en/articles/11487775), Oasis [V](https://joinoasis.com/templates), Zapier ("apps", not checked this round). *Connectors*: Claude (not checked this round). *Connected Apps*: Gemini [S](https://gemini.google/overview/personal-intelligence). *Integrations*: Town [V](https://town.com/docs), Lindy, Poke. *Custom integrations (MCP)*: Town [V] |
| **Skills** | *Skills*: Claude (not checked this round), Town [V](https://town.com/docs), Lindy [S](https://docs.lindy.ai/skills/by-lindy/step-by-step-onboarding.md). Alexa *skills* are third-party voice apps, a different meaning that many parents know |
| **Templates** | *Templates*: Oasis [V], Lindy, Zapier, Notion [V]. *Stock routines*: Town [V](https://www.town.com/docs/routines). *Recipes*: Poke [V] |
| **Memory** | *Memory*: ChatGPT, Claude, Lindy ([competitors.md](competitors.md)). *Brain*: Folk. *Wiki* / *Context & Memory*: Town [V](https://town.com/docs). *Memory files*: Meta Muse. *Personal Intelligence*: Gemini [S]. Rift PRD: "what Rift knows" (FR-9) |
| **Approvals and permissions** | *Allow once / Always allow / Deny*: Grok. *Ask each time / Always allow / Auto*: Town (tools) and *trusted contacts*. *Rules*: OpenAI Dots. *Permissions*: Meta Muse. *Approval mode*: Claude scheduled tasks [V]. *Guardrails*: Lindy. All from [approvals-research.md](approvals-research.md). Rift today: *Approve once · Always OK for {scope} · Edit · Cancel* ([permissions.md](../product/permissions.md)) |
| **The brief / update** | *Morning Briefing*: Oasis [V](https://joinoasis.com/templates/daily-briefing), Town [V](https://www.town.com/docs/routines/stock-routines/morning-briefing). *Briefings*: Martin [V]. *Daily Brief*: Gemini ([competitors.md](competitors.md)). *Pulse* cards: ChatGPT (sunset). *Updates*: Town uses this only for its changelog [V](https://www.town.com/updates), and inside its briefing for topic news [V] |
| **Web page** | *Artifact*: Claude [V](https://support.claude.com/en/articles/9547008-publish-and-share-artifacts). *Canvas*: ChatGPT [S](https://help.openai.com/en/articles/9930697-what-is-the-canvas-feature-in-chatgpt-and-how-do-i-use-it). *Pages*: Perplexity [S](https://venturebeat.com/ai/perplexity-goes-beyond-ai-search-launches-publishing-platform-pages). *Document*: Town [V](https://www.town.com/docs/using-town/town-document). *Chat / app*: v0 [S](https://v0.app/docs/sharing). *Page*: Notion |
| **Household** | *Family Sharing*: Apple [S]. *Family group*: Google [V](https://support.google.com/families/answer/7101025). *Household*: Amazon (help page unavailable, Unknown). *Circle*: Life360 ([search summary](https://northlabapps.com/blog/life360-vs-find-my.md)) [S]. *Trusted Person*: Instinct. *Partner invite*: Anna ([competitors.md](competitors.md)). Rift: *household*, plus a relationship tier called *Family* (ADR-0010 §5a) |
| **The user's AI plan** | *Sign in with ChatGPT*: OpenAI. *AI subscriptions*: Raycast. *BYOK*: Kilo. *Use your ChatGPT subscription*: Hostinger ([byo-plan-onboarding.md](byo-plan-onboarding.md)). Rift PRD: "Connect your Claude or ChatGPT plan" (ON-5a) |
| **The box (internal)** | *Own cloud computer*: Dots, Grok Bot. *Persistent cloud computer*: Instinct [S]. *Session / Workspace*: Cantelop. *Agent VM*: Maritime ([ADR-0016](../adr/0016-agent-box-runtime.md)) |

Patterns:
- Consumer products use plain nouns: routine, reminder, memory, brief.
- Developer and work products use "agent", "template", "connector", "artifact".
- Rift's users are the first group.

## 2. Recommended names

Each concept below gives (a) the user-facing name, (b) the internal name, (c) a definition, (d) why, and (e) example copy.

### 2.1 Routine

- **(a) User-facing:** Routine.
- **(b) Internal:**
  - `routine` for the user's instance (`routines`, `routine_runs`);
  - `automation` only for the umbrella "unattended run" (turn-token `run.kind = "automation"`, also used by the one-shot first-run read);
  - `template` for the definition shipped in the repo.
- **(c) Definition:** Something Rift does for you again and again, on a schedule or when something happens, and tells you about.
- **(d) Why:**
  - It's an everyday word ("morning routine"). Alexa and Town already use it, and the PRD, portal and code (`routine_upsert`, grant kind `routine`) already say it.
  - *Task* clashes with to-dos and with ChatGPT's meaning.
  - *Automation* is technical.
  - *Recipe* means food to a parent planning meals.
  - *Agent* is jargon.
  - *Watcher* is a routine in "Just tell me" mode, not a new noun.
- **(e) Example:** "Done. Your *Family week ahead* routine runs every Sunday at 7pm. Say 'pause it' any time."

### 2.2 Reminder

- **(a)** Reminder.
- **(b)** `reminder` (unchanged).
- **(c)** A message at a time you chose, saying what you asked, once or on repeat.
- **(d)** It's universal. Keep it separate from routines: a reminder repeats your words, while a routine does work each time. One sentence explains the difference.
- **(e)** "⏰ Reminder: pay the maid." · "I'll remind you every Sunday at 8pm."

### 2.3 Lists and notes

- **(a)** List; note. List entries are *to-dos* or *items*, never "tasks".
- **(b)** `list`, `list_item`, `note` (unchanged).
- **(c)**
  - A list is something you add to and tick off (shopping, packing).
  - A note is something you asked Rift to keep and find later (where you parked, a gift idea).
- **(d)** Plain words. The **note vs memory** line:
  - Facts about your life that Rift uses on its own (Ava's swim day) are memory.
  - Things you want to look up later are notes.
- **(e)** "Added milk and eggs to *Groceries*." · "Saved a note: car is on level 3, pillar C4."

### 2.4 Update (and brief)

- **(a)** **Update** is the generic word for what any routine sends. Routine names may use *brief* where it fits ("Morning brief").
- **(b)** The result document `ResultDoc` (stored in `routine_runs.result`; ADR-0006 outcome `result`).
- **(c)** A short message from a routine: bullets, sources, and anything that needs your OK.
- **(d)** The trade-off:
  - "Brief" alone stretched to every routine reads oddly: "your school email brief", "your bill brief".
  - "Update" works for all of them and is what the tech lead asked for.
  - "Digest" is fine in Indian English but sounds like a newsletter.
  - "Report" sounds like work.
  - So: keep *Morning brief* as a name and use *update* as the category word.
- **(e)** "Here's your update for the week ahead…" · "No update today. Nothing new from school."

### 2.5 Page

- **(a)** Page ("web page" the first time).
- **(b)** `page`, `pages` table, `page_publish`, `page_manage`.
- **(c)** A private web page Rift makes from a chat or an update, so you can read it on a bigger screen, print it or forward it. The link stops working after a while.
- **(d)**
  - Everyone knows "web page".
  - *Artifact* and *canvas* are lab jargon.
  - *Document* suggests something you can edit.
  - *Link* names the delivery, not the thing.
  - *Note* is taken.
- **(e)** "Here it is as a page: https://… It works for 30 days. Say 'stop the link' to turn it off."

### 2.6 What Rift knows (memory)

- **(a)** In chat: "what I know about you / about Leo". In the portal: *What Rift knows*. The verbs are *remember, forget, that's wrong*.
- **(b)** `memory` with `fact`, `entity`, `procedure`, `episode` (ADR-0008).
- **(c)** The facts Rift remembers about you and your family, each with where and when it learned them.
- **(d)**
  - "Memory" is fine as a verb but reads as a technical store when used as a noun on a page.
  - "What Rift knows" is already the PRD's phrase.
  - Avoid *brain* and *wiki*.
- **(e)** "Saved: Ava's swim is Fridays 4pm." · "Here's what I know about Leo (3 things)…"

### 2.7 Asking first and permissions

- **(a)**
  - In chat: *Needs your OK* and *Always OK for {named scope}*.
  - Card options stay *Approve once · Always OK for … · Edit · Cancel*.
  - The portal page is *Permissions* (PRD AP-5).
  - The modes stay *Do it · Draft for me · Just tell me*.
- **(b)** `approval_request`, `grant`, `capability`, `manifest` (internal), `mode`.
- **(c)** Rift asks before anything reaches other people. "Always OK" lets it go ahead for one named person, site or routine, and it expires.
- **(d)**
  - The words already ship in [permissions.md](../product/permissions.md).
  - "OK" is universal in Singapore and Indian English.
  - Avoid *grant*, *rule*, *guardrail* and *policy* with users. A bare "always" is never allowed (ADR-0010 §2).
- **(e)** "1 thing needs your OK: invite Arjun to Saturday swim. Reply 1 approve · 2 always OK for this routine · 3 skip"

### 2.8 Household

- **(a)** **Household** for the linked adults. Rename the relationship tier *Family* to **Relatives** in user copy.
- **(b)** `household`, `household_members` (unchanged). Tier enum `family` → `relative` (§4).
- **(c)** The adults who share the kids' schedule, family calendar and tasks with you, while each keeps their own private things private.
- **(d)**
  - "Family" is warmer, but in Rift it already means three different things: the tier for relatives outside the household (ADR-0010 §5a), the "Family" WhatsApp group, and the shared "Family" calendar.
  - "Household" is a plain everyday word in India and Singapore ("household help"), and Rift's docs and code already use it.
  - *Circle* is Life360's word and vague.
  - "Family" stays a casual adjective in copy ("family calendar", "family group"), never a defined term.
- **(e)** "Add Arjun to your household? He'll see the kids' schedule and shared events, not your work meetings."

### 2.9 Connections

- **(a)**
  - The verb is "connect your Google account" or "connect Notion".
  - The noun is *Connections*: the portal page (PT-2) and "your connected accounts".
  - Third-party services are *apps* ("connect an app like Notion").
- **(b)**
  - `connector` for a supported type: Google direct, a Composio toolkit, an MCP server.
  - `connected_account` for the user's link (exists in `packages/db`).
  - "app connectors" in ADR-0019 stays an internal name.
- **(c)** The accounts and apps you let Rift read or use.
- **(d)**
  - ChatGPT has moved users to "apps".
  - "Integration" and "connector" are vendor words.
  - "MCP" is never shown.
- **(e)** "To check school emails I need your Gmail. Tap to connect it (2 minutes): https://…"

### 2.10 Your AI plan

- **(a)** "Your AI plan", or concretely "your Claude plan" / "your ChatGPT plan". For a shared plan: "Priya's plan, shared with you".
- **(b)** `ai_plan` (`ai_plans`, `ai_provider: claude | codex`). Users never see "Codex": OpenAI's own sign-in says ChatGPT.
- **(c)** The Claude or ChatGPT subscription that Rift's thinking runs on.
- **(d)**
  - It matches PRD ON-5a and the onboarding copy.
  - *Subscription* is close but sounds like billing with Rift.
  - Avoid *model*, *provider* and *BYO*.
- **(e)** "Your Claude plan has signed out, so I couldn't do your morning brief. Tap to reconnect: https://…"

### 2.11 Templates (ready-made routines)

- **(a)** No separate noun. Offer **routine ideas** by name ("Morning brief", "Family week ahead"). The portal section is *Routine ideas*.
- **(b)** `template` (repo files, `template_slug`, `template_version`).
- **(c)** A routine Rift has ready for you to switch on and adjust.
- **(d)**
  - "Template" is office software language.
  - Users only care about the routine they get.
  - Town's "stock routines" proves the idea without the word.
- **(e)** "Want me to start one of these? 1 Morning brief · 2 Family week ahead · 3 Sunday bills check"

### 2.12 Skills and tools (internal only)

- **(a)** None. If someone asks "what can you do?", answer in verbs.
- **(b)**
  - `skill`: a markdown playbook in `skills/<name>/SKILL.md` (ADR-0016).
  - `tool`: an MCP tool in the toolhost.
- **(c)** How the agent does a job (skill), and the actions it can call (tool).
- **(d)**
  - Exposing "skills" invites confusion with Alexa skills, and with templates.
  - Tools are an implementation detail.
- **(e)** "I can remind you, keep lists, plan the week, read school emails and draft replies. Want to try one?"

### 2.13 Box and workspace (internal only)

- **(a)** None. In privacy copy only: "your own private computer in the cloud, signed in to your AI plan".
- **(b)** `box` (ephemeral VM) and `workspace` (durable storage), as in ADR-0016.
- **(c)** Where your agent runs, separate from everyone else's.
- **(d)** Dots and Grok Bot use "own cloud computer" for the same idea. Never say "workspace" to users: it collides with Google Workspace.
- **(e)** "Your requests run on your own private computer in the cloud. Other users can't see it."

## 3. Conflicts found in current docs and code

| Where | Today | Problem | Recommendation |
|---|---|---|---|
| PRD FR-1, glossary "Automation", AP-2, AP-6, ADR-0010 §3 | "automation", "routine", "recipe", "one-shot recipe" used for overlapping things | Three words for one idea; "recipe" means food | Users: **routine**. Docs: *automation* = any unattended run (routine or one-shot); drop "recipe" |
| `packages/db/src/schema/memory.ts` `fact_kind`, `packages/tools/src/tools/memory.ts` | fact kind `routine` ("swim Fridays 4pm") | Same word as the product routine | Rename the kind to `schedule` |
| `people_tier` enum in `groups.ts`, ADR-0010 §5a, permissions.md Table 6 | tier `family` | Clashes with household, family calendar, family group | User label **Relatives**; enum `relative` |
| Code (`turn-token.ts`) vs docs | `run.kind = "automation"` with `routineId`; docs and ERD say `routines` table; no `routines` table yet | Fine if *automation* is the umbrella | Keep both; define them in the glossary |
| Glossary "Brief" | "a proactive summary (morning brief, pre-meeting brief, weekly review)" | No generic word for watcher or bill results | Add **Update** (user) and **Result document** (internal); keep Brief as a routine name |
| PRD FR-5 "propose three tasks", ON-7, Asana-style "tasks" | "tasks" | Clashes with to-dos and ChatGPT Tasks | User copy: "things I can do now" or "suggestions". Internal `grant_kind task` and `episode_kind task` can stay |
| Glossary "Workspace" | internal storage | Collides with Google Workspace in user copy | Internal only (already) |
| Glossary "Skill" | playbook | Fine internally; must not leak into copy next to "routine ideas" | Internal only |
| ADR-0016 tool list `routine_upsert` | Fine | — | Add `routine_list`, `routine_control`, `routine_report`, `page_publish`, `page_manage` ([updates-and-pages.md](updates-and-pages.md) §3.4) |
| PRD ON-9 | Assistant name TBD ("Otie") | Product nouns must not depend on it | Copy speaks as "I"; the product name stays "Rift" in links and the portal |

## 4. Rename map (minimal churn; pre-launch, so enum changes are cheap now)

| From | To | Where | Effort |
|---|---|---|---|
| fact kind `routine` | `schedule` | `fact_kind` enum migration, `tools/src/tools/memory.ts` list, memory-design.md, ADR-0008 table wording | One migration + one constant |
| tier `family` | `relative` (UI: Relatives) | `people_tier` enum migration, `@rift/policy` tiers, ADR-0010 §5a, permissions.md Table 6 | One migration, tier tests |
| "recipe", "one-shot recipe" | "automation" (internal) / "routine" (user) | PRD FR-1, glossary | Docs only |
| Glossary entries | Add Update, Page, Template, Result document, Routine idea; redefine Automation | `docs/glossary.md` | Docs only |
| "tasks" in user copy | "suggestions" / "to-dos" | PRD FR-5, ON-7 copy | Docs and copy only |
| Everything else (`routine`, `reminder`, `list`, `note`, `grant`, `turn`, `tool`, `skill`, `box`, `workspace`, `ai_plan`, `connected_account`, `household`) | unchanged | — | None |

The doc and code changes above belong in the PR that adopts these names (AGENTS.md: docs change with behaviour). This file proposes them and changes nothing.

## Sources

All accessed 2026-10-12. Product pages as cited inline. Also:
- [updates-and-pages.md](updates-and-pages.md) §1–2 (the full automation and page tables)
- [competitors.md](competitors.md), [approvals-research.md](approvals-research.md), [byo-plan-onboarding.md](byo-plan-onboarding.md), [permissions.md](../product/permissions.md)
- Code: `packages/db/src/schema/{memory,groups,permissions,accounts}.ts`, `packages/tools/src/turn-token.ts`, `packages/tools/src/tools/*.ts`
- OpenAI apps rename: [help](https://help.openai.com/en/articles/11487775)
- Life360 Circle and Apple Family Sharing: [northlabapps](https://northlabapps.com/blog/life360-vs-find-my.md) [S]
