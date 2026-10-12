# Updates and pages: one generic pipeline for routines, their results, and shareable web pages

> Status: Research · 2026-10-12

> Owner: Adarsh (tech). Question from the tech lead: make the morning brief work like Oasis templates or Town routines. People get bullet points on WhatsApp. If they ask "give me this as a webpage", the agent sends a link to a page. Build it once, generically, so the morning brief, a family week ahead, a school-email watcher and a bill tracker all use the same machinery.
>
> Tags as in [competitors.md](competitors.md): **[V]** read on the vendor's own page on 2026-10-12; **[S]** secondary source or search summary only; **Unknown** means nothing found. Names used here (routine, update, page) follow [naming.md](naming.md).

## Summary

1. **The market has settled on one shape.** An automation is *instructions + trigger + the apps/tools it may use + a mode*. It is made by chatting ("describe it, the assistant builds it"), started from a library of ready-made versions, and shared as a link that copies the **configuration, never the connections or data**. Sources: Town, Oasis, Notion, Zapier, Lindy, Claude, ChatGPT, Gemini.
2. **Nobody we checked does "bullets in chat, page on request" from one structured result.**
   - Town's "updates" (town.com/updates) is its **product changelog**, not a feature. Its Morning Briefing arrives **by email** [V].
   - The nearest precedents:
     - Town AI Documents: routines can create them; shared by a regenerable link [V].
     - ChatGPT Pulse cards: skim, then open for detail. Pulse has been sunset ([competitors.md](competitors.md)).
     - Claude artifacts: private until shared [V].
   - This is open ground for Rift.
3. **Recommendation.** The pipeline:
   - A **template** is a versioned repo file, like a skill: instructions, default trigger, capability manifest, output shape.
   - A **routine** is the user's copy: schedule in their time zone, mode, on/off.
   - A **run** happens in their box on their plan and ends with one ADR-0006 outcome.
   - A `result` carries a **result document** of typed blocks.
   - Two code renderers read the same blocks: **WhatsApp** (short bullets, numbered actions) and a **web page** at `/p/<token>` (our template, no model-written HTML or JS).
   - The agent can also turn any conversation into a page with one tool, `page_publish`.
4. **Pick these up when building:**
   - routine schedules reuse the reminder RRULE engine (needs a one-line ADR-0006 amendment);
   - a new `page.publish` capability (ADR-0010 amendment);
   - share links that survive WhatsApp link previews (never single-use);
   - pages obey "forget" (ADR-0008);
   - sharing a page re-checks the recipient's relationship tier (ADR-0010 §5a).

---

## 1. How others define recurring automations

| Product | Their name | What one contains | Triggers | Output and where it goes | Create / edit | Share |
|---|---|---|---|---|---|---|
| **Oasis** ([templates](https://joinoasis.com/templates), [Morning Briefing](https://joinoasis.com/templates/daily-briefing), [Competitor Monitor](https://joinoasis.com/templates/competitor-monitoring)) | Template → agent | "A real agent with its instructions, model and apps already set". Required and optional apps (Calendar required, Gmail/Slack/Linear optional), model, reasoning effort, turn limit (20–40), "learns across runs" memory, browsing on/off [V] | Tagged "Scheduled". The time setting is not shown [V] | Morning Briefing: "One message every morning with the day already read for you… ends with the three things worth doing first, and why". Competitor Monitor keeps the last snapshot so it can report "the actual diff" plus "one line on why it matters". No sample output; full instruction text not public [V] | "Add to your Oasis", connect apps once (reused by every agent), "review its setup, and hand it the first task" [V] | Template gallery (152 listed). User sharing not documented [V] |
| **Town** ([routines](https://www.town.com/docs/routines), [building](https://www.town.com/docs/custom-routines/wizard), [triggers](https://www.town.com/docs/routines/custom-routines/triggers), [morning briefing](https://www.town.com/docs/routines/stock-routines/morning-briefing), [sharing](https://www.town.com/docs/routines/stock-routines/routine-sharing)) | Routine; "stock routines" | Name, description, **instructions**, **triggers**, **tools**, **mode** ("whether actions run automatically or wait for your approval") [V] | Manual, incoming email, smart email (plain-language condition with free pre-filters), outgoing email, email to assistant, schedule with time zone, calendar start/end/RSVP/changed, voice recording, Slack mention, webhook. Several per routine [V] | Briefing **by email** (schedule, urgent emails, "updates" on chosen topics deduped over 7 days, optional audio) [V]. Routines can create **Town AI Documents** [V] | Describe it in chat, then refine ("make it run at 8 AM") with a live configuration preview; stock routines are "enable, works immediately" [V] | Share link that can be previewed without signing in; the installer reviews scope, then sets their own accounts and mode. "User-specific account connections and permissions remain specific to the installer". Turning sharing off stops new installs. Versioning not stated [V] |
| **Poke** ([creating recipes](https://poke.com/docs/creating-recipes)) | Recipe (also "automations") | Name, description, `inputContext` (what Poke must ask the user), `prefilledFirstText`, required integrations (credentials can be shared) [V]. Automations themselves are described in plain language in chat [S] | Not documented for recipes. Cron-like reminders and automations reported [S] | Chat messages [S] | Kitchen wizard or CLI. "Changes will only affect new sign-ups" [V] | Published recipe gets `https://poke.com/r/<code>` (also a referral link) [V] |
| **ChatGPT Tasks** ([help](https://help.openai.com/en/articles/10291617-tasks-in-chatgpt), page blocked to our fetcher, so via search summary) | Task (on the "Scheduled" page) | A prompt plus a time | One-off, recurring, or "check for changes and notify… when there's a meaningful update" [S] | A chat thread, plus push or email notification [S] | Chat or Scheduled page. 3–15 active tasks by plan [S] | None found |
| **ChatGPT Pulse** | Pulse cards | Overnight research from chats, memory and feedback; Gmail/Calendar opt-in [S] | Daily | 5–10 visual cards that expire at day end unless saved; tap for detail or to start a chat; "Curate" for topics [S] | Thumbs and Curate | None. Sunset 2026-06-22 ([competitors.md](competitors.md)) |
| **Claude scheduled tasks** ([help](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork)) | Scheduled task | Name, prompt, approval mode, frequency, optional model and folder; uses the connectors already set up [V] | Hourly, daily, weekly, weekdays, manual; runs remotely while the computer sleeps [V] | Each run is its own session; the Scheduled page shows past runs. Notifications not covered [V] | "Create with Claude" (asks follow-ups, proposes name, schedule, description) or manual; `/schedule` in chat [V] | Not covered |
| **Gemini scheduled actions** ([Google blog](https://blog.google/products/gemini/scheduled-actions-gemini-app/), [9to5Google](https://9to5google.com/2025/06/06/gemini-app-scheduled-actions/)) | Scheduled action; separately **Daily Brief** | A prompt with time in it [S] | Once, daily, weekly, monthly; runs "within an hour" of the time [S] | Chat result plus push notification [S] | Say it in chat; Gemini confirms. Edit on web; max 10 [S] | None found |
| **Lindy** ([templates](https://docs.lindy.ai/fundamentals/lindy-101/templates), [actions](https://docs.lindy.ai/fundamentals/lindy-101/actions)) | Agent ("a Lindy"); template | Workflows of triggers → actions, integrations, memory [S] | Many app triggers, schedules, agent-to-agent messages [S] | Wherever its actions write; tasks can be shared as public links ([changelog](https://www.lindy.ai/changelog)) [S] | Install a template ("Add", configure, "Turn on"), then edit in the Flow Editor; "Step by Step Onboarding" forms for shared templates [S] | Community template links [S] |
| **Zapier Agents** ([best practices](https://help.zapier.com/hc/en-us/articles/24593355420429)) | Agent; template | Instructions, actions (apps), data sources [S] | On demand, schedule, from a Zap or MCP, app triggers; "publishing activates the trigger" [S] | Activity tab (2-day history by default) [S] | From a template or scratch [S] | Public template link: recipient gets "a new agent with the same instructions, actions, and data integrations"; files only if they already have access [S] |
| **Notion Custom Agents** ([help](https://www.notion.com/help/custom-agent)) | Custom Agent; templates | Plain-language instructions, triggers, tools and connections (no full workspace access by default), web toggle, permission levels [V] | Recurring (frequency, time, **time zone**, shows next run), Notion events, Slack events, combinable [V] | Pages, database rows, Slack posts; activity log per run [V] | Through AI chat, a template, or scratch; **version history with restore** [V] | Shared like a page; a duplicate is private and **does not inherit connections or run history** [V] |
| **Martin** ([briefings](https://docs.trymartin.com/background-tasks/briefings)) | Briefings ("background tasks") | Frequency plus topics ("My schedule for today", "Important emails from my team", "Weather updates") [V] | Daily or weekly [V] | **Email** [V] | Dashboard or iOS settings, not chat [V] | None |
| **Instinct** ([instinct.com](https://instinct.com)) | Unknown | Nothing documented publicly; a review mentions "standing instructions" [S] | Unknown | Unknown | Text it | Unknown |
| **Alexa+** ([routines by voice](https://digprjsurvey.amazon.com/csad/help/node/TR10VgRL0uV9H384FM)) | Routine | Actions plus when [S] | Time, device events | Spoken or device actions | **By voice**: "describe what you want to happen and when", then edit in the app [S] | Not in the source |
| **Meta AI on WhatsApp** ([WABetaInfo](https://wabetainfo.com/whatsapp-beta-for-android-2-25-9-14-whats-new/)) | "Tasks" (beta reports) | Reminders and recurring messages ("daily weather updates") [S] | Time | WhatsApp message [S] | Chat; a "Tasks" list in Meta AI settings to view and delete [S] | None |

**What to take from this**

- **The definition converges on four parts:** instructions, trigger, tools, mode (Town, Notion, Claude). Rift's ADR-0010 already has the stronger version of "tools": the **capability manifest**. A template should therefore be *instructions + default trigger + manifest + output shape + default mode*.
- **Chat-first creation with a visible preview is the norm** (Town, Claude, Gemini, Alexa+). The preview is where Rift's "nothing runs until confirmed" (RIFT-39) and the manifest grant fit.
- **Sharing copies configuration only** (Town, Zapier, Notion, Poke). Connections, grants and data always stay with the person who installs it. Rift should adopt this when shareable routines arrive (later).
- **Briefs in the market go to email or an app feed, not to WhatsApp.** Town says outright that reliable WhatsApp briefings are impossible on the official API ([competitors.md](competitors.md)). A WhatsApp-native brief with a "see it as a page" escape hatch is a real difference.
- **Run quality details worth copying:**
  - Oasis keeps the last snapshot so it can report diffs.
  - Town dedupes topic updates over 7 days.
  - Notion shows the next run time before you save.
  - Gemini's "within an hour" shows how loose others are; Rift targets the minute.

## 2. How assistants make shareable pages

| Product | What gets shared | Default and options | Viewer needs an account? | Revoke / delete | Notes |
|---|---|---|---|---|---|
| **Claude artifacts** ([help](https://support.claude.com/en/articles/9547008-publish-and-share-artifacts)) | Interactive artifact (model-written code) | "Artifacts start private to you"; options: specific people (beta), organisation, anyone with the link [V] | Yes, "Everyone needs a Claude account", except legacy chat-published artifacts [V] | Unpublish permanently deletes its storage and can't be republished; delete removes access [V] | Sharing a chat artifact also exposes the chat's attachments; "Only open shared artifacts from people you trust" [V] |
| **ChatGPT canvas** ([help](https://help.openai.com/en/articles/9930697-what-is-the-canvas-feature-in-chatgpt-and-how-do-i-use-it)) | Read-only canvas, like a shared conversation | Share link, all plans [S] | No [S] | Like shared chats [S] | — |
| **Perplexity Pages** ([VentureBeat](https://venturebeat.com/ai/perplexity-goes-beyond-ai-search-launches-publishing-platform-pages)) | Article made from a thread ("Convert to Page") | Published, link-viewable; sources disagree on whether pages are indexed [S] | No [S] | Switch back to private [S] | Public by design; the wrong model for family data |
| **Gamma** | Decks and pages | Link sharing; password or expiry options not confirmed [S] | Unknown | Unknown | Its domain was abused for phishing pages in 2025 ([report](https://book.st-hakky.com/en/business/gamma-ai-phishing-risk-safety-settings)) [S]. A lesson for any host of user-generated pages |
| **v0** ([sharing](https://v0.app/docs/sharing)) | Chat and generated app | **Private by default**; "Unlisted: anyone with the link… not indexed"; "Public… may be indexed" [S] | Private: yes. Unlisted: no | Change visibility | Clean three-level model worth copying in words |
| **Town AI Documents** ([help](https://www.town.com/docs/using-town/town-document)) | Markdown document | "Anyone with the link can view"; regenerate the link to kill old URLs [V] | No | Regenerate link | Routines can create them [V] |
| **Lindy** ([changelog](https://www.lindy.ai/changelog)) | A task | Public link [S] | No | Unknown | — |
| **Poke** | No pages found; recipe links only [V] | — | — | — | — |

**Best practice for Rift**

1. **Never render model-written HTML or JS.** The model produces typed blocks. Our own server-side templates turn them into HTML with every string escaped.
   - Claude and Gamma show the cost of hosting generated code: a sandbox, trust warnings, phishing abuse.
   - Rift's runs are often **tainted** (school emails, forwards; ADR-0010 §4). Block text is untrusted data and gets no markup passthrough.
2. **Unguessable, revocable, expiring links, not single-use.**
   - The token is ≥128 random bits, and only its hash is stored. URLs contain no names, ids or titles.
   - It can't be single-use: WhatsApp's link-preview fetch and phone prefetchers would use it up.
   - Instead: expiry, revoke, regenerate (as Town does), and a view counter.
3. **v1 default is "unlisted" (v0's word), not "private" in v0's sense.** v0's *Private* is invite-only; its *Unlisted* is anyone-with-the-link. A WhatsApp parent won't sign in to read a brief, so the v1 default is:
   - not listed anywhere;
   - `noindex`;
   - a generic link preview that shows no content;
   - sent only to the user.
   - Wider sharing is a separate, explicit act.
   - The truly private option (portal sign-in required) comes in P1 and is forced for sensitive data classes.
   - **Trade-off for the tech lead:** unlisted is one tap to read but leaks if forwarded. Sign-in is safe but adds friction. Recommendation: unlisted plus a short expiry now, sign-in for sensitive pages next.
   - **Why random tokens, not HMAC-signed stateless links:** revoke, withdraw-on-forget, expiry changes and view counts all need a DB row anyway. A stored token hash gives all of that, and a signature would add nothing.
4. **Personal data:**
   - A page holds only what the run already showed the user in chat.
   - Pages with sensitive data classes (health, money, exact location) need a portal sign-in to view (P1).
   - Pages follow "forget" and account deletion.
5. **Mobile first, no JS:**
   - a single column;
   - system fonts plus one small stylesheet;
   - readable at 360 px;
   - tap targets for source links;
   - works on old Android browsers inside WhatsApp's in-app browser.
6. **No shared caches.** Render on each request from stored blocks (cheap) with `Cache-Control: private, no-store`, so revoke and forget take effect at once.
7. **Separate hostname** from the portal (no portal session cookies in scope) and a strict CSP with no scripts.

## 3. Design

### 3.1 Concepts

```mermaid
flowchart LR
    T["Template<br/>repo file, versioned<br/>instructions, trigger, manifest, output shape"] -- "user picks or chat creates" --> R["Routine<br/>user's copy: schedule in user tz,<br/>mode, extra instructions, on/off"]
    R -- "due" --> RUN["Routine run<br/>DBOS workflow, user's box, user's plan"]
    RUN --> O{"Outcome<br/>ADR-0006"}
    O -- "nothing_to_report" --> Q["Silent, logged"]
    O -- "result" --> DOC["Result document<br/>typed blocks"]
    O -- "blocked" --> B["One line: what the user must do"]
    DOC --> GATE["Notification gate"]
    GATE --> WA["WhatsApp renderer<br/>bullets, numbered actions"]
    DOC -.->|"user says page"| PG["Page renderer<br/>/p/token, same blocks"]
    CHAT["Any conversation"] -- "page_publish" --> PG
```

| Concept | Where it lives | Owned by | Changes how |
|---|---|---|---|
| **Template** | `packages/templates/<slug>/` in the repo (code-reviewed, like skills) | Rift | PR; `version` bumps |
| **Routine** | `routines` row | User | Chat (`routine_upsert`), portal later |
| **Run** | `routine_runs` row + DBOS workflow | System | Never edited |
| **Result document** | `routine_runs.result` (jsonb) or `pages.doc` | System | Immutable once written |
| **Page** | `pages` row + token | User | Publish, extend, revoke |

**Why templates are files, not rows (v1).**
- They are product code: reviewed, tested by evals, versioned in git.
- The box already loads `skills/<name>/SKILL.md` natively (ADR-0016 §5).
- A DB table is needed only when users can publish their own templates (later; Town and Poke links).
- A routine created freely in chat ("every Friday tell me which bills are due") has `template_slug = 'custom'` and carries its own instructions inline.

### 3.2 Template file

```
packages/templates/morning-brief/
  template.yaml      # manifest, trigger default, output shape, version (validated by zod in CI)
  SKILL.md           # the playbook the agent follows on each run (mirrored into the workspace)
  evals/             # fixture inputs → expected outcome kind and sections
```

```yaml
# template.yaml (illustrative)
slug: morning-brief
version: 3
name: Morning brief                      # user-facing, from naming.md
summary: Today's plan, what changed overnight, what needs you.
trigger: { kind: schedule, rrule: "FREQ=DAILY", at: "07:30" }   # user can change
late_policy: { send_late_until: "10:00" }  # after that, skip (replaces ADR-0006 backfill)
quiet_if_empty: false                    # brief still sends "Nothing on today" (watchers: true)
default_mode: do_it                      # ADR-0010 §3
manifest:                                # capability manifest, ADR-0010 §0 vocabulary
  capabilities: [calendar.read, mail.read, memory.read, list.write, message.self]
  recipients: []                         # none: only the user
needs: [calendar]                        # connections required; missing → blocked outcome with a link
output:
  sections:
    - { key: today,       title: "Today",            max_items: 8, required: true }
    - { key: changed,     title: "Changed overnight", max_items: 5 }
    - { key: needs_you,   title: "Needs you",         max_items: 5 }
    - { key: waiting_on,  title: "Waiting on others", max_items: 5 }
    - { key: next_step,   title: "Do first",          max_items: 1 }
  whatsapp: { max_lines: 14 }
```

More templates on the same schema: `family-week-ahead` (weekly, Sun 19:00), `school-mail-watch` (event trigger, `just_tell_me`, `quiet_if_empty: true`, M4), `bill-tracker` (weekly + due-date nudges), `weekly-review` (GN-7).

### 3.3 Result document (the one output format)

Every routine result, and every ad-hoc page, is the same document. The model fills it through a tool; the toolhost validates it; code renders it.

```ts
// packages/core/src/result-doc.ts (sketch)
const Text = z.string().max(400);                       // plain text only; renderers escape
const Source = z.strictObject({
  label: z.string().max(60),                            // "School email, 3 Oct", "Family calendar"
  ref: z.string().max(80).optional(),                   // source_ref id (ADR-0008); toolhost checks it is the user's
  url: z.string().url().startsWith("https://").optional(), // only https; shown as a plain link
});
const Item = z.strictObject({
  type: z.literal("item"),
  title: Text, detail: Text.optional(),
  when: z.string().max(40).optional(),                  // already formatted in the user's zone by the tool
  who: z.string().max(60).optional(),                   // "Ava", "Arjun"
  badge: z.enum(["new", "changed", "due", "overdue", "done"]).optional(),
  source: Source.optional(),
});
const Block = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("heading"), text: z.string().max(80) }),
  z.strictObject({ type: z.literal("text"), text: Text }),
  z.strictObject({ type: z.literal("bullets"), items: z.array(Text).max(12) }),
  Item,
  z.strictObject({ type: z.literal("table"), columns: z.array(z.string().max(30)).max(5),
                   rows: z.array(z.array(z.string().max(80)).max(5)).max(40) }),
  z.strictObject({ type: z.literal("callout"), tone: z.enum(["info", "warning", "urgent"]), text: Text }),
  z.strictObject({ type: z.literal("actions"), items: z.array(z.strictObject({
      label: z.string().max(40),
      do: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("ask"), prompt: z.string().max(200) }),   // becomes a user turn: "Brief me on Leo's trip"
        z.strictObject({ kind: z.literal("needs_ok"), id: z.string() }),          // toolhost-created item, ADR-0010 §3
        z.strictObject({ kind: z.literal("page") }),                              // "see this as a page"
      ]) })).max(5) }),
]);
export const ResultDoc = z.strictObject({
  v: z.literal(1),
  title: z.string().max(80),                 // "Thursday 15 Oct", "Week ahead: 18–24 Oct"
  sections: z.array(z.strictObject({ key: z.string().max(30), title: z.string().max(60).optional(),
                                     blocks: z.array(Block).max(30) })).max(10),
});
```

Rules:
- **Plain text everywhere.** No Markdown, HTML or WhatsApp markup is interpreted. Renderers add the formatting, and asterisks or underscores in the data are escaped.
- **Actions never name tools.** `needs_ok` items are created by the toolhost when an out-of-manifest step is drafted or skipped, so the model can't invent an approval. `ask` replays a fixed prompt as if the user typed it, at user priority.
- **Sources are mandatory** for items that come from mail or calendar (WK-1 "each item cites its source"). The toolhost rejects a `ref` that isn't one of this user's source records.
- **Data classes are not taken from the model.** The run records the union of `data_classes` from the descriptors of the tools it called (ADR-0010 §0). The page inherits that set and uses it for tier checks and sign-in rules.

### 3.4 Tools (toolhost, MCP; existing `noun_verb` naming and `riftTool` shape)

Keep the number of tools small: tool search is off for latency (ADR-0016), so every description sits in the cached prefix.

| Tool | Input (zod, abridged) | Returns | Policy descriptor | Notes |
|---|---|---|---|---|
| `routine_upsert` (already in the docs' tool list) | `{ routine_id?, template?: slug \| "custom", name?, schedule?: { rrule, at: "HH:mm", starts_on?: date }, instructions?: string≤1500, mode?: "do_it"\|"draft_for_me"\|"just_tell_me", enabled?: boolean }` | `{ routine_id, status: "proposed"\|"active", preview: string }` (preview text built by code) | Internal (map to `reminder.self` until a `routine.write` capability is added). **Activation is never a tool**: it happens through the verified YES card flow like a grant (ADR-0010 §1 last row) | Changes to the manifest (new capability or recipient) send the routine back to `proposed` for that part only (ADR-0010 §3 "Editing") |
| `routine_list` | `{}` | name, when (local), mode, on/off, next run, last outcome | `memory.read` | — |
| `routine_control` | `{ routine_id, action: "pause"\|"resume"\|"delete"\|"run_now" }` | new state | internal (`reminder.self`) | `run_now` = preview run; outward steps are drafts on the first run |
| `routine_report` | `{ outcome: { kind: "nothing_to_report", reason } \| { kind: "result", urgency: "normal"\|"time_sensitive", expires_at?, doc: ResultDoc } \| { kind: "blocked", what_user_must_do: string≤200 } }` | `{ ok }` | `message.self` | Only exposed when the turn token is `run.kind = "automation"`. Validated against the template's `output.sections`. The run's final step; free text from the CLI is ignored as usual (ADR-0016 §4 step 5). **Once per run**, idempotent by turn id |
| `page_publish` | `{ doc?: ResultDoc, run_id?: uuid, expires_in_days?: 1–90 }` (exactly one of `doc`/`run_id`) | `{ page_id, url, expires_at }` | **new capability `page.publish`, effect `to_self`, auto** (needs an ADR-0010 amendment, rule 4; until then map to `message.self`) | `run_id` re-renders a stored result with **no model call**. The link goes only to the user via `send_to_user` |
| `page_manage` | `{ action: "list"\|"revoke"\|"extend", page_id?, days? }` | pages with title, created, expires, views | internal | "Stop that link" |

**Rules for routine turns and groups.**

- In an automation turn (`run.kind = "automation"`) the toolhost does **not** offer `send_to_user`. The only way out is `routine_report` → gate, so a run can't skip quiet hours, budget or dedupe.
- A run that ends without `routine_report` is stored as `failed`. Nothing is sent and it is logged; after two failures in a row the user gets one line: "I couldn't do your morning brief today."
- `interrupted` and `failed` are **storage statuses** on `routine_runs`, not new ADR-0006 outcome kinds.
- `routine_*` and `page_*` are **private-only in group turns** in v1 (`isGroupTurn → PRIVATE_ONLY`, like every existing tool). A group page needs group-only content plus `group.post`, which is later.
- The brief's `publish_page` is named `page_publish` here, to match the `noun_verb` convention.

Sharing with others is **not** a new tool in v1: the user forwards the link themselves (and Rift says so). When Rift sends it for them later, it goes through the existing outward tools (`draft_outbound`, `whatsapp.send` ask first per recipient, `group.post` ask each, privately), plus a tier check (§3.9).

The fast path: when a user replies "page" (or taps the `page` action) to a routine message, the **worker handles it in code**. The outbox message is linked to its `run_id`; the worker calls the page service and replies with the link in about a second, with no box wake.

### 3.5 Database (Drizzle, `app` schema, RLS by `user_id` like the existing tables)

```sql
routines (
  id uuid pk, user_id fk, household_id fk null,         -- household routines later
  template_slug text not null,                          -- 'custom' for chat-made ones
  template_version int not null,                        -- version the user confirmed
  name text not null,
  instructions text null,                               -- user's extra instructions ("school items first")
  schedule_rrule text null, schedule_at time null,      -- local wall clock, same RRULE subset as reminders
  time_zone text not null,
  trigger jsonb null,                                   -- event triggers later: {kind:'event', source:'gmail', filter:{...}}
  next_run_at timestamptz null,                         -- computed in the user's zone (recurrence.ts)
  mode routine_mode not null,                           -- reuse do_it | draft_for_me | just_tell_me (turn-token enum)
  manifest jsonb not null,                              -- snapshot the user confirmed; backs the routine grant (grant_kind 'routine')
  status routine_status not null,                       -- proposed | active | paused | deleted
  confirmed_at timestamptz null, created_by_turn uuid, timestamps
)
routine_runs (
  id uuid pk, routine_id fk, user_id fk,
  scheduled_for timestamptz not null,                   -- unique (routine_id, scheduled_for): one run per due time
  routine_version int not null, template_version int not null,
  turn_id uuid null,
  outcome run_outcome null,                             -- nothing_to_report | result | blocked | interrupted | failed
  urgency text null, reason text null,
  result jsonb null,                                    -- ResultDoc
  needs_ok jsonb not null default '[]',                 -- ids of drafted/skipped approval_requests
  data_classes text[] not null default '{}',
  delivered_message_id uuid null,                       -- outbox row
  gate_decision text null,                              -- sent | deferred | batched | suppressed_dup | suppressed_budget | expired
  expires_at timestamptz null, timestamps
)
pages (
  id uuid pk, user_id fk,
  token_hash bytea unique not null,                     -- sha256(token); token never stored
  run_id uuid null fk,                                  -- or null for ad-hoc
  doc jsonb not null,                                   -- ResultDoc snapshot
  title text not null, data_classes text[] not null,
  audience page_audience not null default 'link',       -- link | signed_in (P1) | recipient (later, per-person token)
  shared_with_user_id uuid null,                        -- later: one row/token per recipient so each can be revoked
  expires_at timestamptz not null, revoked_at timestamptz null, withdrawn_reason text null,
  view_count int not null default 0, last_viewed_at timestamptz null, timestamps
)
```

- `outbox_messages` gains `deliver_after timestamptz null` and `run_id uuid null`. A brief can then be computed early and still arrive on the minute, and a "page" reply can find its run. The payload already supports numbered choices.
- Retention:
  - `routine_runs.result` is cleared after 90 days, keeping the outcome and metadata.
  - `pages.doc` is deleted 7 days after `expires_at` or at once on revoke.
  - Account deletion cascades.
  - Episodes (ADR-0008, kind `routine_run`) keep only the summary.

### 3.6 Schedules: reuse the reminder engine

Reminders already store an RRULE plus a local wall-clock time and zone. A 30-second DBOS sweep fires them once per due time and moves `due_at` on (`apps/worker/src/reminders.ts`, `recurrence.ts`). Routines should use the same model (`next_run_at` + `routineSweep`), not one DBOS cron schedule per routine as ADR-0006 currently says. Reasons:

- People say "every other Sunday" and "first Monday of the month". RRULE holds those; cron does not without extra code.
- It gives one parser and one set of DST tests for reminders and routines.
- Knowing `next_run_at` lets the box manager **pre-wake with jitter**. Boat start limits are 12/min, 60/h, 200/day (ADR-0016 §6a), so 07:00 for every user can't wake all boxes at 07:00.
- It avoids thousands of DBOS schedule rows.

The run starts at `next_run_at − lead`, where lead is 5–20 min, jittered per user and spread across the hour. The message is held with `deliver_after = next_run_at`. Late policy per template (`send_late_until`) replaces `automaticBackfill`. **Follow-up:** a short amendment to ADR-0006 (schedules) in the PR that builds this. `recurrence.ts` needs `BYMONTHDAY`/`BYSETPOS` for "first Monday".

### 3.7 Run flow (DBOS)

```mermaid
sequenceDiagram
    autonumber
    participant SW as routineSweep (30 s)
    participant WF as routineRun workflow
    participant BM as box manager
    participant BOX as user's box (CLI on user's plan)
    participant TH as toolhost
    participant GATE as notification gate
    participant OB as outbox

    SW->>WF: start id routine:{id}:{scheduled_for} (idempotent)
    WF->>WF: step: load routine, check active, plan connected, needs met
    alt plan signed out or connection missing
        WF->>WF: outcome blocked, what the user must do
    else ready
        WF->>BM: step: pre-wake box (jittered, start limits)
        WF->>WF: step A: record dispatched (turn id)
        WF->>BOX: step B: turn with run claims: automation, routineId, mode, manifest
        BOX->>TH: reads (calendar, mail, memory) as allowed by the manifest
        BOX->>TH: out-of-manifest step: drafted or skipped, becomes a needs_ok item
        BOX->>TH: routine_report(outcome, doc)
        TH->>WF: validated outcome and data classes
    end
    WF->>GATE: step: decide on outcome, not text
    alt nothing_to_report and quiet_if_empty
        GATE-->>WF: suppressed, logged
    else quiet hours, budget, duplicate or not urgent
        GATE-->>WF: deferred or batched into next brief
    else allowed
        GATE->>OB: render WhatsApp, deliver_after scheduled time
    end
    WF->>WF: step: store run, advance next_run_at, usage
```

- **Priority:** routine turns use the `turns` queue at priority 2, so a user message cancels or overtakes them if they haven't reached an outward step (ADR-0006).
- **Crash:** box turns are never replayed (ADR-0016). An `interrupted` run gets one retry as a *new* turn only if it made no outward step, and only within the late policy window; otherwise it is skipped with a log entry.
- **No plan:** the run ends `blocked` with "Reconnect your Claude plan so I can do your morning brief", at most once a day. Whether a calendar-only brief falls back to Rift's own small model (glossary: "with Rift's small model as fallback") is a product call. The default is no, since plans are mandatory (ON-5a).
- **Taint:** a watcher reading school mail is tainted, so its block text is untrusted. The renderer escapes it and never turns it into links except `source.url`. Outward steps follow typed slots or become drafts (ADR-0010 §3–4).
- **Memory:** runs write at most `inferred` facts (ADR-0008); the episode summary records the run.

### 3.8 Notification gate (do not spam)

The gate reads the typed outcome only, in this order:

1. **Expired.** `expires_at` has passed: drop it.
2. **Empty.** `nothing_to_report`: silent when `quiet_if_empty`. Otherwise one short line ("Nothing new today. Enjoy the quiet morning.").
3. **Duplicate.** If every item key (title + when + source ref) was in this routine's last delivered run within 7 days (Town's 7-day dedupe), suppress it. If only some are, mark the rest "still open" rather than repeating them.
4. **Quiet hours.** Defer to the end of quiet hours. `time_sensitive` may break through only if the user allowed that routine to.
5. **Daily proactive budget.** Default 6 per user per day, counting reminders the user set themselves at 0. Over budget, non-urgent results are **batched into the next brief** under "Since your last brief" (RT-3).
6. **One message per run.** At most one trailing line offers the page.

### 3.9 Renderers

**WhatsApp (code, `packages/channels`)**
- Uses WhatsApp's own formatting only: `*bold*` section titles and `•` bullets. No tables: a table becomes up to 5 bullet rows, then "+12 more".
- Cap at `whatsapp.max_lines` (default 14, about 900 characters). When anything is cut, end with "Reply *page* to see all of it."
- Items read as `• 4:00pm Swim — Ava (school calendar)`: the time first, the source in brackets.
- Actions are numbered replies, not buttons, which are unreliable on Baileys: "Reply 1 to approve inviting Arjun · 2 always OK for this routine · 3 skip". They are stored as the outbox payload's numbered choices, and code resolves them.
- No links in routine messages by default. Links appear only when the user asks for a page. This keeps proactive messages link-free for ban hygiene (ADR-0002) and matches what the tech lead asked for.

Example morning brief:

```
*Thursday 15 Oct*
*Today*
• 8:15am School drop — Leo (you)
• 4:00pm Swim — Ava (family calendar)
• 7:30pm Dinner with the Shahs (your calendar)
*Changed overnight*
• Parent–teacher meeting moved to Fri 9am (school email, 14 Oct)
*Needs you*
• Sign Leo's trip form by Fri (school email, 13 Oct)
*Do first:* sign the trip form — it's due tomorrow.
1 thing needs your OK: invite Arjun to Saturday swim — reply 1 approve · 2 always OK for this routine · 3 skip
```

**Web page (code, our template)**
- **Route.** `GET /p/:token` on a **separate hostname** from the portal, so portal session cookies are never sent. It's a Route Handler in the portal app or a tiny service; both work.
- **Lookup.** Hash the token, then look up the page. Anything not live (missing, expired, revoked, withdrawn) gets the same plain "This link has expired" page, so no oracle.
- **Rendering.**
  - Server-rendered React from the stored doc, with every string as text; no `dangerouslySetInnerHTML`.
  - Mobile-first single column, system fonts, one inline-hashed stylesheet, no images except our logo.
  - Shows the title, "Made by Rift for you on 15 Oct, 7:30am" and an expiry note.
  - Source links are `rel="noopener noreferrer nofollow"`.
- **Headers:**
  - `Content-Security-Policy: default-src 'none'; style-src 'sha256-…'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  - `X-Robots-Tag: noindex, nofollow, noarchive`;
  - `Referrer-Policy: no-referrer`, so the token never leaks to a clicked source;
  - `Cache-Control: private, no-store`;
  - `X-Content-Type-Options: nosniff`;
  - HSTS.
- **Link preview.** Open Graph title "A page from Rift", no description, no content. A preview must not show family data in a chat list.
- **Abuse.** Rate limits per token and per IP. Views are counted, not logged with IPs beyond normal security logs.
- **Print stylesheet.** Parents print school lists.

### 3.10 Ad-hoc pages from any conversation

"Make this a webpage", "send me the packing list as a page", "give me Leo's term dates as a page":

1. The agent builds a `ResultDoc` from the conversation and its tools, for example a `table` of term dates or `bullets` for a packing list.
2. It calls `page_publish({doc})`.
3. It replies with one line and the link: "Here it is: https://… It works for 30 days; say 'stop the link' to turn it off."

If the user means the last brief, the agent (or the code fast path) uses `run_id` and makes no new model call.

Pages are **snapshots**. Asking again makes a new page. A **live page** that always shows a routine's latest run ("pin my family week ahead") is later.

### 3.11 Creating and editing by chat

> **Priya:** every Sunday at 7pm send me a family week ahead
> **Rift:** Here's what I'll do:
> *Family week ahead* — every Sunday, 7:00pm (Singapore)
> Reads: your calendars and the family calendar, school emails, your lists
> Sends: a summary to you only. It never messages anyone else.
> Reply *YES* to start, or tell me what to change. Want a preview now?

- The agent calls `routine_upsert({template: "family-week-ahead", schedule: {rrule: "FREQ=WEEKLY;BYDAY=SU", at: "19:00"}})` and gets back a **preview built by code** from the manifest. The model doesn't write the preview, so it can't understate the manifest.
- The verified YES activates the routine and creates the `routine` grant. "Preview now" is a `run_now`.
- **Edits:**
  - "Make it 6pm and put the helper's days off first": schedule and instruction changes save at once with a receipt ("Updated: Sundays 6pm, helper's days off first").
  - "…and send it to Arjun too": adds a recipient, so it's a manifest change. That part needs a YES, and the first run to Arjun is a preview (ADR-0010 §3).
- **Template upgrades.** A routine keeps the manifest it was confirmed with.
  - When template version N+1 ships, the routine moves to N+1 at once if the new manifest is within the confirmed one.
  - Otherwise it runs N+1's instructions inside the old manifest. New steps become ordinary `needs_ok` items, and Rift asks once: "Your morning brief can now include school emails. OK?" No old template versions need to be kept.
- **Standing preferences** said about one routine ("school items first in my brief") are stored as the routine's `instructions`. Preferences about Rift in general stay ADR-0008 procedures. Neither ever widens the manifest.

### 3.12 Sharing a page with family

- **v1:**
  - The user forwards the link themselves. Rift's reply says plainly that anyone with the link can see it until the expiry date.
  - Pages whose data classes include health, finance or exact location (P1: these need sign-in) get no forward hint.
- **P1, "send it to Arjun":**
  - Create a **separate token per recipient**, so each can be revoked, and send it through the existing outward path: `whatsapp.send`, ask first per recipient, only to people who messaged Rift first (ADR-0002).
  - **Tier check first:** the page's `data_classes` against the recipient's tier (ADR-0010 §5a).
  - A helper-tier recipient can't get a page with event titles they aren't part of. Rift offers "a version with only Ravi's pickups" (a filtered copy) or declines.
  - Posting a link into a family group is `group.post`: asked privately each time, and the page is checked against the lowest tier present.
- **Later:** household routines that deliver to each opted-in adult, each with their own view, and shareable *routines* (config-only links, like Town and Zapier).

### 3.13 Forget, deletion and expiry

- Pages **and stored run results** (`routine_runs.result`) store the `source_ref`s and fact ids they used. Both are registered in `memory_derivation` (ADR-0008) so "forget" cascades.
- On forget, the run result is cleared and marked withdrawn. `page_publish({run_id})` and the "reply page" fast path refuse a withdrawn result and offer a fresh run instead, so an old brief can't bring a forgotten fact back.
- When a source is forgotten, affected pages are **withdrawn** ("This page was removed because you asked me to forget something in it"). The user can ask for a fresh one.
- Defaults:
  - ad-hoc pages expire in 30 days;
  - routine pages expire in 14 days;
  - the user can extend a page up to 90 days.
- Delete account (PT-6) removes all pages and runs at once.

### 3.14 Security checklist

| Threat | Control |
|---|---|
| Model or email content injects script or markup | Typed blocks only; server-side escape; CSP with no script; https-only `source.url`; no HTML/Markdown passthrough; rendering tests with hostile strings |
| Guessing or leaking links | 128-bit random tokens, hash stored; no PII, names or ids in URLs; `no-referrer`; generic preview; `noindex`; rate limits |
| Link outlives its purpose | Expiry, revoke, regenerate, withdraw on forget; no shared caching |
| Page shows more than the viewer should see | Data classes from tool descriptors (not the model); per-recipient tokens with tier checks; sign-in for sensitive classes (P1) |
| Portal session abuse via pages | Separate hostname; no cookies read; `frame-ancestors 'none'` |
| Phishing look-alikes on our domain | Only our template, no user HTML; fixed Rift header and footer; no forms |
| Spam from routines | Gate on typed outcomes; budget; dedupe; batching; one message per run |
| Duplicate briefs after a crash | Workflow id per due time; outbox idempotency key `routine:{id}:{scheduled_for}`; box turns not replayed |

## 4. v1 vs later

| Item | v1 (M2, with the morning brief) | Later |
|---|---|---|
| Templates | Repo files: `morning-brief`, `family-week-ahead`, `weekly-review`, `custom` | `school-mail-watch`, `bill-tracker` (M4, Gmail); user-published templates and share links |
| Triggers | Schedule (RRULE + time zone), run now | Events (new school email, calendar changed, 15 min before a meeting), several triggers per routine |
| Modes | All three; v1 templates are mostly `do_it` (self-only) | — |
| Result document | Full block set | More block types (image from a forwarded circular, checklist synced to a list) |
| WhatsApp renderer | Bullets, numbered actions, "reply page" | Per-user length preference |
| Pages | `page_publish`, `page_manage`, link-only, 30-day expiry, user forwards | Sign-in-required pages for sensitive data; per-recipient share tokens via Rift; live pages bound to a routine; portal list of pages |
| Gate | Quiet hours, budget, dedupe, empty handling, batching into next brief | Learned importance; per-routine budgets |
| Household | Personal routines only | Household routines with per-adult views |
| Docs to amend when built | ADR-0006 (routine schedules use RRULE sweep and `next_run_at`); ADR-0010 (`page.publish` capability, `routine_report`); architecture overview §6.2 and ERD; glossary | — |

## Sources

All accessed 2026-10-12.

- Oasis: [templates](https://joinoasis.com/templates) · [Morning Briefing](https://joinoasis.com/templates/daily-briefing) · [Competitor Monitor](https://joinoasis.com/templates/competitor-monitoring)
- Town: [routines](https://www.town.com/docs/routines) · [building routines](https://www.town.com/docs/custom-routines/wizard) · [triggers](https://www.town.com/docs/routines/custom-routines/triggers) · [morning briefing](https://www.town.com/docs/routines/stock-routines/morning-briefing) · [routine sharing](https://www.town.com/docs/routines/stock-routines/routine-sharing) · [AI documents](https://www.town.com/docs/using-town/town-document) · [updates (changelog)](https://www.town.com/updates)
- Poke: [creating recipes](https://poke.com/docs/creating-recipes) · [Saner review](https://blog.saner.ai/poke-reviews/) [S]
- OpenAI: [Tasks in ChatGPT](https://help.openai.com/en/articles/10291617-tasks-in-chatgpt) · [canvas](https://help.openai.com/en/articles/9930697-what-is-the-canvas-feature-in-chatgpt-and-how-do-i-use-it) · Pulse: [eWeek](https://www.eweek.com/news/openai-chatgpt-pulse/) [S]
- Anthropic: [scheduled tasks](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork) · [publish and share artifacts](https://support.claude.com/en/articles/9547008-publish-and-share-artifacts)
- Google: [scheduled actions](https://blog.google/products/gemini/scheduled-actions-gemini-app/) · [9to5Google](https://9to5google.com/2025/06/06/gemini-app-scheduled-actions/) [S]
- Lindy: [templates](https://docs.lindy.ai/fundamentals/lindy-101/templates) · [actions](https://docs.lindy.ai/fundamentals/lindy-101/actions) · [changelog](https://www.lindy.ai/changelog) [S]
- Zapier: [Agents best practices](https://help.zapier.com/hc/en-us/articles/24593355420429) [S]
- Notion: [Custom Agents](https://www.notion.com/help/custom-agent)
- Martin: [briefings](https://docs.trymartin.com/background-tasks/briefings)
- Instinct: [instinct.com](https://instinct.com) · [Stork review](https://www.stork.ai/en/instinct) [S]
- Amazon: [routines by voice with Alexa+](https://digprjsurvey.amazon.com/csad/help/node/TR10VgRL0uV9H384FM) [S]
- Meta: [WABetaInfo on Meta AI reminders](https://wabetainfo.com/whatsapp-beta-for-android-2-25-9-14-whats-new/) [S]
- Pages: [Perplexity Pages, VentureBeat](https://venturebeat.com/ai/perplexity-goes-beyond-ai-search-launches-publishing-platform-pages) [S] · [v0 sharing](https://v0.app/docs/sharing) [S] · [Gamma phishing report](https://book.st-hakky.com/en/business/gamma-ai-phishing-risk-safety-settings) [S]
- Rift: PRD (WK-1, RT-1..4, AP-2..6), ADR-0002, ADR-0006, ADR-0008, ADR-0010, ADR-0016, [competitors.md](competitors.md), code in `apps/worker/src/reminders.ts`, `recurrence.ts`, `packages/tools/src/turn-token.ts`, `packages/db/src/schema/messaging.ts`
