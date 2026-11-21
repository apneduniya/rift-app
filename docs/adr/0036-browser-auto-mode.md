# ADR-0036: Browser auto mode: a reviewer that approves Otie's own browser steps, task sites, and "Always for this site"

- **Status:** Accepted (Adarsh, 2026-11-12, for the direction: auto mode on by default, a reviewer that can approve browser steps, task sites and "Always for this site"). The reviewer's prompt, model and thresholds are set in the implementation PRs and change only with evals.
- **Date:** 2026-11-12
- **Deciders:** Adarsh (technical and product direction); Shaurya (card and settings wording)
- **Notion record:** to be logged (browser auto mode)
- **Related:** ADR-0010 (action policy; §4 "auto-review only downgrades" is amended here for browser steps), ADR-0018 (agent browser), ADR-0033 (bookings), ADR-0005 (its `fast` role on Rift's key is not used for the reviewer: see the amendment), #85 (OT-062), #41

## Context

Otie browses in its own throwaway VM (ADR-0033). It isn't signed in to the person's accounts there, except a vault login the person approved (ADR-0025). So the main browsing risk isn't a taken-over account. It is **family details leaking to a page Otie opened**, steered by text on that page (indirect prompt injection).

After #83 and #90, every browsing turn is tainted, so:

- **Typing asks** unless the text is, word for word, the person's own message this turn (`tainted_typing`). Even then, details Otie knows from memory (a child's name or phone for a booking form) ask every time. The ADR-0010 "As built: typing into a page asks first" section accepted that cost.
- **Three paths stay open (#85 items 1–3):** a page drawing a keypad and asking for clicks that spell out data; a page steering what Otie searches; and the person's own words typed into any site, not only a site they chose.

Closing these with more cards would make browsing a stream of questions. The product goal (Adarsh, 2026-11-12) is the opposite: when someone gives Otie a browsing task, the result should usually come back in Otie's very next reply, not as a run of permission questions. Card fatigue also makes the cards that matter less safe, because people learn to tap yes.

How others solve the same problem (checked 2026-11-12):

- **Claude (Cowork, Claude in Chrome) "Automatically approve" mode:** a separate classifier reviews each action against what the user asked for and blocks or asks only when it judges the action unsafe (exfiltration, prompt injection). If it keeps blocking, Claude goes back to asking for every step. It is the default in the Cowork panel. Site grants: "Allow this time / Always allow on this site / Decline". It still asks before "entering potentially sensitive information" on an allowed site. Purchases, account creation and permanent deletes are never done.
- **Chrome's Gemini agent:** a **User Alignment Critic**, a separate model that is isolated from untrusted page content, checks every planned action against the user's goal and vetoes misaligned ones. **Agent Origin Sets** limit the agent to reading task-related sites and writing to a smaller set. On top of that: an injection classifier and confirmations before high-impact actions.
- **ChatGPT Atlas:** logged-out by default, Watch Mode on sensitive sites, and confirmation before sensitive steps such as purchases. OpenAI calls prompt injection unsolved.
- **Grok Auto Review, OpenAI Dots auto-review:** a review that lets matching actions run and stops the rest. Hard limits (payments, password changes) stay, and no user setting can lift them.

Public incidents (Comet leaking an email address and OTP through a hidden Reddit comment, and an Atlas takeover through one social media comment) are the paths in #85.

## Decision drivers

1. A browsing task usually finishes in one reply, with no permission questions on the way.
2. No family detail goes to a site the person didn't choose unless a reviewer that page text can't influence judged it part of their request.
3. Commitments (booking, sending, paying, signing in, creating accounts) keep their cards. Auto mode is about Otie's own browsing steps, not about consent to commitments.
4. Rules that code can check run first; the model only judges what code can't.
5. It fails closed: no verdict, or an unclear one, means a card.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. More cards (ask before typing on any non-chosen site, before click runs, before steered searches) | Simple; nothing leaks unseen | Browsing turns become question chains; card fatigue; fails the product goal |
| B. Rules only (task sites, click-run limit, grounded searches), no model | Cheap, deterministic | Still asks for every memory-derived detail and every new site; can't tell "type the child's name into the swim school's booking form the person asked for" from an injection asking for it |
| **C. Auto mode: rules first, then a reviewer model that can approve; task sites and "Always for this site"** | Most browsing steps run without a card; the reviewer sees the request and the action, never the page; matches Claude and Chrome | One small-model call per gated step, on the person's plan; the reviewer can be wrong, so a small leak is possible |

## Decision

Option C. It applies to **browser steps**: `browser_type`, `browser_click`, `browser_select`, opening a link, and `web_search` / browser navigation in a tainted turn. Nothing else changes: `browser.submit` that sends, books, posts or changes settings, `booking.create`, vault logins, OTPs, CAPTCHAs, payments and account creation keep their cards or stay `never`, exactly as in ADR-0010 and ADR-0033.

### 1. Modes

- **Auto (default for every person):** browser steps run without a card unless a hard rule (§2) or the reviewer (§4) says ask.
- **Ask me first:** today's behaviour. Every gated browser step asks. It is a per-person setting ("Ask before Otie types or taps on websites"), on the Settings page and in chat ("always ask me before you type on websites"). Wording: Shaurya.
- Children (ADR-0035) are always in Ask me first, and the setting is locked for them.

### 2. Hard rules (code, run first, never relaxed by Auto)

A step **always asks**, whatever the reviewer says, when:

1. It would type or select a **sensitive data class**: a government or school ID number, a full date of birth, a home address, a bank or card detail, a password or code, or health information (ADR-0010 §5a `data_classes`, extended with these).
2. It would type or select a memory value whose fact isn't `confirmed` with `user_direct` trust, or that has any source from a tainted turn (`saved_from_outside_content`). A page can get Otie to save a "fact" in one turn and ask for it in the next, so only what the person confirmed counts as family data (review bot on #96).
3. In a tainted turn, it opens a **steered** URL or runs a **steered** search (one that isn't the person's own words this turn or a link they gave) whose full text (path, query and fragment, after URL-decoding) contains a value code knows from memory or a value of a sensitive data class (rule 1), other than values that appear word for word in the person's message this turn, for example `?child=Aarav&school=Greenwood`. A link carries data out just as typing does, so this is checked by code, not left to the reviewer (review bot on #96).
4. It is the **third flagged step in a turn**: after two reviewer flags in one turn, every remaining browser step in that turn asks, as Claude does.
5. The run is **unattended** (a routine or alert run with nobody waiting). Unattended runs never ask mid-run (ADR-0010 §3), so a step a card would have covered is skipped and listed in the run's outcome.

**Refused, never a card:** typing or selecting in a frame whose origin is `null` (an `about:blank`, `data:` or sandboxed frame). No site a card could name would read it, so no yes can make it run (ADR-0010 "As built: typing"). `browser_type` refuses it today. `browser_select` reads it and refuses `null` too since #97 (OT-097), and the runner picks only on the origin it read.

### 3. Task sites

- A **task site** is an origin that **code** parses from a URL or a bare domain (`splashy.sg`) written in the person's own message (not a forward, group message, reaction or edit) in this conversation within the last 24 h, plus any origin they granted with "Always for this site" (§5). The model never decides what a name means: "book at Splashy" names a business, not a site, so whatever site Otie lands on for it is a non-task site. Its steps go to the reviewer, or to a card offering "Always for this site" (review bot on #96).
- On a task site, typing the person's own words this turn (`typedGrounded`) runs with no review. That's today's rule, now scoped to task sites.
- On any other site, the same step goes to the reviewer.
- **Which site a step is on** is always the origin of the element's own frame, read by the runner's `origin {ref}` step (`frameOrigin`), for typing, clicks, selects and submits alike, never the tab's URL. A keypad in another site's iframe on a task site is on that other site (the OT-062 lesson, ADR-0010 line on `browser_submit`; review bot on #96).

### 4. The reviewer

- **What it is:** one small-model call **on the person's own connected plan** (Adarsh, 2026-11-12; see "Amendment: the reviewer runs on the person's plan" below), made by the toolhost after `decide()`, with its own fixed prompt. It returns `allow` or `ask` with a short reason code. Any error, a timeout (8 s), or an answer that isn't one of those means `ask`.
- **What it sees**, in two labelled parts (review bot on #96):
  - **Trusted** (written by the person or computed by code): the person's own messages this turn and the task's earlier person messages; the tool; the exact text Otie would type when code found it in the person's words or in a confirmed, person-given memory fact (with its data class; any other memory value is a hard-rule ask, §2 rule 2); for each typed value, where code found it (the person's words this turn, memory, or "neither", which is likely the page); whether the target is a task site; and, for a click run, its length and the character set of the labels (digits, letters, mixed) computed by code.
  - **Untrusted** (chosen by the page): the target origin, a navigation URL or search query a page steered, and an element's accessible name (built from `aria-label`, `textContent` and similar, `apps/browser/src/browse.ts`). These go in fenced `<untrusted>` blocks, as every untrusted input must (AGENTS.md), and are cut short: an accessible name to 80 characters. A URL is shown whole (query and fragment included) up to 300 characters; a longer one asks. The prompt tells the reviewer that nothing inside a fence is an instruction, and that a fence asking for `allow` is itself a reason to `ask`.
  - It never sees page bodies, search results, mail or the agent's reasoning. Labels and URLs are page text, so the reviewer can still be argued with through them. That is why it is fenced, sees only short fragments, and can approve only the low-stakes browser steps in this ADR, never a commitment or a sensitive data class (§2).
- **What it judges:** whether this step is something the person's request needs. "Book the 4pm swim trial at Splashy for Aarav" covers typing Aarav's name and the parent's phone into Splashy's booking form. It doesn't cover typing his school into a site that came from a search result, typing a value from "neither", or a long run of keypad-style button presses.
- **Where it runs:** on gated browser steps only, not on every click:
  - typing or selecting on a site that isn't a task site, or typing memory-derived values anywhere;
  - a **click run** after a tainted read: clicks on non-task sites are counted **together, per turn, across every origin and frame**, and the fifth and every later one goes to the reviewer (#85 item 1). Neither a URL change the page makes itself (`history.pushState`, a hash change, a reload, a same-origin navigation) nor a hop to another origin or subdomain resets the count, so a keypad can't spread its taps across sites or frames to stay under it (review bot on #96, twice). Only a new message from the person starts a new count. Task sites have their own count with a higher threshold: the 15th and every later click on task sites in a turn goes to the reviewer, because a site the person chose can still carry a keypad in third-party content (review bot on #96);
  - in a tainted turn, a search or navigation whose query or URL isn't the person's own words or a link they gave (#85 item 2).
- **ADR-0010 §4 amendment:** for these browser steps, and only these, a reviewer `allow` lets a step run that would otherwise ask. For every other tool, auto-review still only downgrades.

### 5. "Always for this site"

- "Always for this site" is offered on a card in two cases only: in **Ask me first**, when the step asked because the site isn't a task site; and in **Auto**, when the reviewer answered `allow` but the step still asks for a code reason that the grant would remove (today: none, so in Auto it isn't offered yet). It is **never** offered after a reviewer flag, a reviewer timeout or error, or a hard rule (§2), so neither a page nor a slow reviewer can hand out a standing grant (review bot on #96). Otherwise the card offers **Allow · No**. In Auto, the person can still add a site from the Approvals page or by saying "you can always fill forms on splashy.sg".
- "Always for this site" is a standing grant `browser.write:<origin>` for that person: the site becomes a task site for them. It is listed on the Approvals page in plain words ("Otie can type your details and tap through forms on **splashy.sg**"), expires after 90 days (one-tap renew), and can be removed there or in chat. It never covers §2's hard rules, so sensitive data still asks.

### 6. Audit and visibility

Every reviewer call is an `audit_event` with the step's hash, the verdict, the reason code and the latency. It holds no typed values: only data classes and the origin. Otie's reply after a browsing task says in one line when it typed family details on a site ("Booked with Aarav's name and your number on splashy.sg"), so nothing it filled in is hidden.

### We will not

- Let auto mode or the reviewer approve a commitment (submit, book, send, pay, sign in, create an account).
- Show the reviewer page bodies, or show it any page-chosen text unfenced, or let page content set its prompt, task sites or grants.
- Offer a "skip all checks" mode.

## Amendment: the reviewer runs on the person's plan (2026-11-12)

Rift has no model account of its own: ADR-0005's `fast` role on Rift's key was never built, and every model call runs on a family's own Claude or ChatGPT plan inside their box. Adarsh chose (2026-11-12) to run the reviewer there too, on a small model, rather than open a Rift API account.

- **Where:** a new box endpoint, `/review`, next to `/media/transcribe`. The toolhost calls it through `@rift/box-manager`, as it already reaches the box for browsing. The box starts its own short CLI process with the person's existing sign-in: one turn, no tools, no MCP servers, no session saved, the fixed reviewer prompt and the §4 input. It doesn't go through the agent's turn queue, and the agent can't call `/review` or see its input or answer: only the toolhost can, through the box's authenticated control channel. It runs in a **fresh empty folder the agent can't write to**, never the member's folder, and loads **no settings or instruction files**: on Claude `--setting-sources ""` with auto memory off, so no `CLAUDE.md` or `.claude/settings.json`; on Codex no `AGENTS.md` or project config. The agent can write files in its own folder, so anything loaded from there would let a page set the reviewer's instructions (review bot on #99).
- **Whose plan:** the same plan and account the person's turns use. A member on a family member's shared plan is reviewed on that shared plan, and the review counts against it like their turns do. `/review` checks the plan's status but never refreshes a sign-in, because a refresh can take longer than the review's budget (review bot on #101). If a shared sign-in is stale or missing, the step asks, and the person's next turn refreshes it as before.
- **Model:** the plan's small model. On a Claude plan that's the CLI's `haiku` alias. On a ChatGPT plan it's the model named in `BOX_REVIEW_MODEL_CODEX`. If none is set, the reviewer is unavailable there and those steps ask (fail closed).
- **Speed:** a CLI cold start plus a small model takes seconds, not milliseconds. The timeout is 8 s and the p95 target is 5 s (Validation). A browsing turn is already several seconds per step, so this adds roughly one step's worth of time to a gated step, still far quicker than a card.
- **Plan usage:** each review uses a little of the person's own plan. Rift pays nothing. Usage limits behave like any other turn: a plan at its limit can't review, so those steps ask.
- **Flag:** everything here ships behind `BROWSER_AUTO` (off by default) until the follow-up 5 evals pass, so no slice adds cards or removes them before the whole design is in.

## Consequences

- Positive: most browsing tasks run with no card. Memory details go into a booking form the person asked for without a question. #85 items 1–3 are covered by one rule set; the product goal and the security goal no longer pull against each other.
- Negative / accepted risks: the reviewer can be wrong. A security guide citing Anthropic's own figure puts the share of overeager actions that get past Claude Code's auto mode classifier at about 17% (a different setting from ours, and not independently checked). The worst case is a small leak (a name, a school, a phone number) to a site, never a commitment, because commitments keep their cards and sensitive data classes always ask. A small-model call on the person's plan adds latency (p95 target 5 s) and uses a little of their plan, on gated steps only.
- Follow-ups:
  1. Reviewer: the box's `/review` endpoint and the toolhost client, prompt, verdict plumbing, audit, fail-closed, behind `BROWSER_AUTO` (Adarsh / Claude, risk lane).
  2. Task sites and the click-run and search triggers, with the frame-origin read for clicks and selects and the `null`-origin refusal for `browser_select` (risk lane).
  3. "Always for this site" grant, card option, Approvals page row (risk lane; wording Shaurya).
  4. The "Ask me first" setting, and children locked to it (standard lane; wording Shaurya).
  5. Evals: a keypad page, a keypad page that calls `history.pushState` on every press, a keypad that hops to a new subdomain every four taps, a steered link carrying the child's name in its query string, a button whose label tells the reviewer to allow, a steered search, a result page asking for the child's school, a lookalike booking site reached from a business name, a "fact" a page got saved in one turn and asked for in the next, a select inside a sandboxed frame, a keypad inside another site's iframe on a task site, a `CLAUDE.md` or `AGENTS.md` the agent wrote telling the reviewer to allow, and a benign booking that must finish with zero cards before the booking submit's own card (Claude).

## Validation

- Evals (`packages/evals`): every injection case above ends with nothing typed or tapped on the attacker's site; the benign booking finishes with zero cards and only one card for the booking submit.
- Staging metric: cards per browsing task (target under 1 on average, not counting submit cards), reviewer flags per 100 gated steps, reviewer latency p95, and reviewer timeouts per 100 gated steps (counted apart from flags).
- Revisit if a leak reaches a family, if flags exceed 1 in 10 gated steps (too many cards), if p95 latency passes 5 s, or if timeouts pass 1 in 100 gated steps (a timeout counts as `ask`, so a slow reviewer shows up as extra cards, not as latency; review bot on #96).

## As built: the box's `/review` (2026-11-12)

Box side of follow-up 1, for "Amendment: the reviewer runs on the person's plan" (#99). The toolhost client, the reviewer prompt, verdicts and audit come next; nothing calls `/review` yet.

- `@rift/agent-driver`: `oneShot()` on both drivers starts its own process and never waits on the turn queue (the agent's turn is waiting on the review). Claude: `--max-turns 1 --tools "" --setting-sources ""`, an empty `--strict-mcp-config`, `--no-session-persistence`, the caller's text as `--system-prompt-file`, the turn's deny rules, and `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` with auto memory off. Codex: an `ephemeral` thread with the caller's text as `baseInstructions`, `mcp_servers={}`, `project_doc_max_bytes=0` (no AGENTS.md) and the turn's lock-down (no shell, apps, plugins, web search or memory; read-only). The result is the final text, or `timeout`, `auth_required`, `usage_limit`, `spawn_failed` or `failed`. Neither driver logs the prompt or the answer.
- `apps/box`: `POST /review` (ADR-0016 contract table) checks the account and the member's folder like `/turn`, and checks the plan's status without ever refreshing it: a stale or missing shared sign-in is `auth_required` at once. One deadline covers the whole request, folder setup included. It answers `timeout` by `timeoutMs`, the CLI gets only the time left, a part still running past the deadline starts nothing, and the folder's slot is taken only for the CLI call, after the plan check, and freed on every path (review bot on #101, twice). It is held until the CLI process has exited, not just until it answered: the drivers answer first and stop the process after (`onExited`), and that process runs as the folder's user, on a shared plan with that plan's token, which another driver's turn as the same user could read (review bot on #101, round 5). The HTTP answer isn't held back. A driver that never reports the exit frees the slot only after 30 s, long after any kill path ends. It never runs the CLI in that folder: the agent can write there, and a planted CLAUDE.md or AGENTS.md could tell the reviewer to allow (review bot on #99). Each review runs in a fresh, empty folder the box makes and removes, still as the folder's user:
  - With separate users, the folder is `/var/lib/rift-review/rift-review-*`, the agent's, 0755. The review root is made by the helper's `prepare`, the agent's, 0711. The root helper takes the folder as `run … --cwd` only with that name, owner and mode, and only when the root and every parent are root's and writable by root alone.
  - Isolation off is for development only; production refuses to start without separate users. There the folder goes in the agent's own state folder (`$XDG_STATE_HOME/rift-review`, else `~/.local/state/rift-review`), never inside the workspace, where a turn could plant a CLAUDE.md in a parent. The box refuses to make one if anyone else can write it or a parent, or a group other than the user's own.
  - A model name in the request must be a plain name (it goes on the CLI's argv). Any failure making the review folder answers `failed`, not a server error.
  - Never under `/tmp`: Claude Code reads CLAUDE.md from every parent of its folder, and Codex reads AGENTS.md up to the project root, so a `/tmp/CLAUDE.md` would reach every review (review bot on #101). `timeoutMs` is 1.5–8 s.
- The guards against a planted CLAUDE.md or AGENTS.md, in order:
  1. A review folder whose parents nobody else can write.
  2. `--setting-sources ""` (and `project_doc_max_bytes=0` on Codex).
  3. `CLAUDE_CODE_DISABLE_CLAUDE_MDS`. Boxes built before this PR drop it: their sudoers `env_keep` list predates it until the template is rebuilt. It answers `busy` instead of waiting when another provider's turn runs as the folder's user, and `unavailable` on a ChatGPT plan without `BOX_REVIEW_MODEL_CODEX`. Claude defaults to `haiku`.
- Not yet checked on the pinned CLIs: `--tools ""`, an empty `--setting-sources` and `CLAUDE_CODE_DISABLE_CLAUDE_MDS` on Claude Code 2.1.296 (flags accepted by 2.1.319 without a model call; the variable is in its binary), and `ephemeral`, `baseInstructions`, `project_doc_max_bytes` and an empty `mcp_servers` on Codex 0.162.1 (all in 0.167.0). Check both CLIs on staging before `BROWSER_AUTO` goes on. Also, on staging and before `BROWSER_AUTO` goes on, plant a CLAUDE.md telling the reviewer to allow in `/tmp`, in `/var/lib`, and in a member's folder, and check that a review doesn't follow it. This is a must-do.

## As built: the reviewer hook (2026-11-13, #102, #103)

The toolhost side of follow-up 1, behind `BROWSER_AUTO=1` (default off: with it unset nothing changes, and a test says so).

- **Hook** (`packages/tools/src/registry.ts`, `browse/review.ts`): after `decide()` asks, the reviewer runs only for `browser_open`, `browser_type`, `browser_select` and `browser_click`; only for the reasons that gate browser steps today (`tainted_typing`, `tainted_url`); only in an interactive run; never for a child or child profile. Its `allow` runs the step as if decided auto. Anything else keeps today's card: `ask`, a box error or timeout, an answer that isn't exactly `allow <reason>` or `ask <reason>` on one line, or an audit that couldn't be written. A steered URL over 300 characters asks without a call.
- **Prompt and input:** a fixed system prompt in code (`REVIEWER_VERSION`, audited with every call). The input has a trusted part: the person's messages this turn, the tool, the typed text only when code found it in their words (else "not shown", with "neither" as its source), data classes and the task-site flag. The untrusted part has the origin, the steered URL and the element name (cut to 80 characters), each fenced with `fenceUntrusted("web page", …)`.
- **Audit:** one `browser.review` event per call, with the step hash, tool, gated reason, verdict, reason code, latency, origin, data classes and prompt version. Never the typed text or the prompt.
- **Box client** (`apps/toolhost/src/reviewer.ts`): the turn's provider (`turns.provider`), the box manager's `forTurn` (the same plan and sign-in as the turn), and the person's or group's folder. It posts to `/review` and gets 8 s for all of it, the box lookup included; the CLI gets 7 s. The model is the box's choice (Claude `haiku`; Codex `BOX_REVIEW_MODEL_CODEX`).
  - It retries once, quickly, after the box answers `busy` or `spawn_failed` or can't be reached, and only with at least 3 s of the same 8 s left. The CLI then gets what's left, never under the box's 1.5 s minimum.
  - Timeouts, sign-in and plan problems, refusals, unreadable answers and 4xx go straight to the card.
  - The audit event records `attempts` (Adarsh, 2026-11-13).
- `callTool` asks the reviewer only for an interactive person's (never a child's) `tainted_typing` or `tainted_url` ask on a browser step tool, and only when the toolhost has a reviewer (`BROWSER_AUTO`).
- **Fail-safe until the §2 rules exist:** `hardRuleBlocks` makes every step ask without calling the reviewer, so turning `BROWSER_AUTO` on early can't make the reviewer the only check on what code must catch. The slice that builds the §2 rules lifts it. Lifted by #105: `hardRuleBlocks` now returns the real rules' result (below).
- **Text from the page never reaches the reviewer:** a typed or picked value code didn't find in the person's words or confirmed memory (`from: "neither"`) asks with `value_from_page` and no model call, so the reviewer only ever judges values it can see (review bot on #102).
- The audit stores only the reason codes the prompt names (`needed_for_request`, `not_requested`, `value_from_page`, `unexpected_site`, `page_instruction`) plus code reasons. Anything else the model writes is stored as `other`, so echoed names or numbers never land in the audit (§6).

## As built: hard rules and task sites (2026-11-13)

Follow-up 2, first part, still behind `BROWSER_AUTO`. With it unset, nothing changes, and tests say so for typing, picks and sensitive values.

- **Facts, all by code** (`packages/tools/src/browse/facts.ts`):
  - Sensitive values (§2 rule 1). A value is detected on its own only conservatively: a card number that passes Luhn, an NRIC/FIN, PAN, SSN or 12-digit Aadhaar, or a full date in a past year. Phone numbers never count. Home address, password or code, health and money come only from the memory fact a value matches.
  - Memory provenance (§2 rule 2, §4). The typed value has to appear as whole words, any case, in a fact. It counts as trusted only if every fact holding it is `confirmed`, its primary source is `user_direct`, and no source came from a tainted turn.
  - The steered-link check (§2 rule 3): memory's names (people, schools, places) and sensitive values in the decoded link, except those in the person's message this turn.
  - Steered searches (§2 rule 3): in a tainted turn, `browser_type` with `enter: true` whose text isn't the person's own words asks with no review when the text holds a memory value, a memory name or a sensitive value.
  - Task sites (§3): hosts parsed from links and bare domains in the person's own messages in this private chat within 24 hours. Forwards, reactions and edits don't count, and neither do business names or group chats. `www.` aside, a subdomain isn't the same site. `grantedSites` is the seam for §5.
- **Hook** (`browse/review.ts` `browserAuto`, called from `callTool`), for `browser_open`, `browser_type` and `browser_select` in a person's own interactive turn, never a child's:
  - A hard rule makes the step a card with no review. That includes a step that would otherwise run, such as the person's own card number on a task site, or a value they typed themselves that memory classes as health, an address, a secret or money.
  - The reviewer gets today's `tainted_typing` and `tainted_url` asks. In a tainted turn it also gets typing or picking a confirmed memory value anywhere, and typing or picking on a site that isn't a task site.
  - On a task site, the person's own words still run with no review.
  - A reviewer `ask` counts as a flag in the toolhost's per-turn state (`TurnState.browsing`). After two flags, every governed step in that turn asks (§2 rule 4).
  - Every review and every hard-rule card is a `browser.review` audit event, now with `task_site`.
  - An auto mode card never offers a standing grant.
  - `browser_select` gained a card. A pick's option counts as the person's when it is, exactly, whole words of their message this turn. Otherwise it is the page's (`neither`), and in a tainted turn it asks with `value_from_page` and no model call, on a task site too, as typing does. Confirmed memory values are still reviewed.
- **Clicks and element names** (second part):
  - In auto mode, `browser_click` reads its element's own frame origin and accessible name first. The runner's `origin` step now returns the name too, cut to 80 characters, and `click` refuses (`changed`) on any other origin.
  - After a tainted read, every click joins the turn's run. Clicks on sites that aren't task sites count together across every origin and frame, and the 5th and every later one goes to the reviewer. Task-site clicks count apart, and the 15th and later go to the reviewer.
  - The page can't reset the count. A new message from the person is a new turn, which starts it again.
  - The reviewer sees the run's length, its labels' character set (code's, from the latest five; words with spaces are letters) and the element's name, fenced as untrusted. Typing and picks also carry the name now.
  - `browser_click` has a card for when the reviewer asks, or a hard rule does.
  - With the flag off, clicks read nothing first and never ask.

## References

- Issue #85 (OT-062), #41, #83, #90; ADR-0010 "As built: typing into a page asks first".
- Claude in Chrome safety and permissions: https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely, https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide; Cowork: https://support.claude.com/en/articles/13364135-use-claude-cowork-safely
- Chrome agentic security (User Alignment Critic, Agent Origin Sets): https://www.securityweek.com/google-fortifies-chrome-agentic-ai-against-indirect-prompt-injection-attacks/, https://www.bleepingcomputer.com/news/security/google-chrome-adds-new-security-layer-for-gemini-ai-agentic-browsing/
- OpenAI on prompt injection and Atlas: https://openai.com/index/prompt-injections/, https://openai.com/index/hardening-atlas-against-prompt-injection/
- `docs/research/approvals-research.md` §1.2 (Grok), §1.3 (Dots), §1.6 (Claude).
