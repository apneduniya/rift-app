# ADR-0023: Build the sign-up profile from the person's own mail and calendars, on their own AI plan, as private candidates they confirm

- **Status:** Accepted (Adarsh, 2026-10-18). Implements the locked scope's "Here is what I learned" step (Flow A step 5, Part 6)
- **Date:** 2026-10-18
- **Deciders:** Harshith (data model, security); product calls are the founders' (Otie MVP scope, locked 2026-10-16)
- **Notion record:** to be logged (profile scan; the three default automations; helper has no role)
- **Related:** ADR-0005 (own plans, zero Otie tokens), ADR-0006 (durable execution, routines), ADR-0008 (memory: facts, evidence, inferred and confirmed), ADR-0010 (action policy, untrusted content), ADR-0016 (boxes), ADR-0019 (connectors), ADR-0021 (family, child profiles), ADR-0022 (live pages); Otie MVP scope Flow A step 5, Part 6 "What I learned /start/profile"

## Context

The locked MVP scope replaces "type your children by hand" with a profile Otie builds from mail and calendars (Flow A step 5, "Here is what I learned"). The screen shows live progress while the scan runs, then the family found (children with name, age or school level, school, platforms seen; partner; helper), "about you" (work, regular events, key contacts, upcoming dates), each with where it came from ("found in 14 mails"). The person confirms, edits or removes each item and switches suggested automations on or off. Save creates the family members and the automations. Competitors (Town, Fo by Wajo) follow the same pattern.

This raises four questions. Who pays for the extraction? Where does mail content go? What may a model reading untrusted mail do? What reaches the family, and when?

## Decision drivers

- Zero Otie-paid tokens (ADR-0005): extraction runs on the person's own plan.
- Mail and calendar content is untrusted (ADR-0010). Reading it must not be able to cause any action.
- Privacy: one person's scan is theirs alone until they confirm it. Nothing about other family members' mail is read.
- No mail content in Otie's database or in durable checkpoints. Ids, counts and short evidence quotes only.
- Reuse the existing readers, toolhost jobs, box turns and routines rather than adding services.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Toolhost reads (no model), the worker puts fenced headers and previews in one box turn on the person's own plan, whose only tool is `profile_report`; candidates stored as proposed | Zero Otie tokens; the model can do nothing but report; content isn't stored; reuses readers, jobs and turns | One large prompt (capped); needs the plan first, so the scan starts at the AI plan step, not the accounts step |
| B. The box agent pages through mail itself with `mail_recent` | No new job | The model drives what is fetched; general tools are offered to a tainted run; slower, many turns |
| C. Extract on an Otie-paid model in the worker | Starts right after accounts | Breaks ADR-0005 §0 (zero Otie tokens) |
| D. Store the fetched digest (encrypted) at the accounts step and extract later | Reading starts earlier | A new store of mail content at rest |

## Decision

Option A.

1. **Queue.** "Continue" on the accounts step queues a `profile_scans` row for the person (`queued`, one open scan per person). A worker sweep (every 15 s, `app_private.profile_scans_claim`, ids only) starts a DBOS workflow per claim.
2. **Their own plan only.** The workflow runs only on a connected plan the person owns (or the dev provider locally), never on one a parent shares. A shared plan would put their mail in someone else's CLI session. A box that resolves to another sign-in fails with `not_own_plan`. Without a plan the scan stays queued; the claim lapses after a minute and it is tried again, for up to 7 days.
3. **Read: no model.** The worker asks the toolhost (`/jobs`, service token `profile_scan_read` naming the person and the scan). The toolhost is the only service that calls Composio. It reads that person's own accounts only, through the same readers as `mail_recent` and `calendar_events`:
   - mail from the last 90 days, paged: headers and a preview of at most 200 characters; promotions and social are skipped; at most 200 mails per account and 300 in all;
   - calendar events from 90 days back to 60 days ahead: at most 150 per account and 200 in all.

   As it goes, it writes progress (`mails_read`, `events_read`, `accounts_read`) for the live page. It stores a ref index (`m12`/`e3` → account label, connection id, mail or event, provider id, date). The index holds ids only and is cleared when the model reports or the scan ends. The content goes back to the worker in the response (each mail and event with its provider id and connection, which the prompt never shows) and is not stored.
4. **Extract: one box turn, one tool.** In the same DBOS step (so no checkpoint holds the mail), the worker builds the prompt: fixed rules first, then the mail lines and the event lines, each block in `<untrusted source="mail|calendar">`, with anything inside the content that reads like a fence tag broken up (`fenceUntrusted`/`escapeUntrusted`, ADR-0010 §4). It then runs one fresh box turn:
   - The turn token has the new run kind `profile_scan` (with the scan id) and `tainted: true`.
   - `allowedTools` is `mcp__rift__profile_report` only, which also limits Codex's `enabled_tools`.
   - The toolhost offers that tool alone to such a turn. Its MCP call handler now refuses any tool not offered to the turn, so a tool can't be called by name.
   - `callTool` enforces both directions: a scan calls only `profile_report`, and only a scan may call it.
   - The policy sees the run as unattended (`just_tell_me`, manifest `message.self`), like `routine_report`.
   - It asks the box manager for a box sized for a long job (`{ work: "long_job", needs: "standard" }`, ADR-0016 dynamic sizing).
5. **Report: code checks everything.** `profile_report` takes up to 60 items. Each item has typed fields per kind (`ProfileDetailsSchema` in `@rift/core`, strict, capped), the refs it was seen in and a short quote. The toolhost then:
   - keeps only refs that are in this scan's index, from accounts that are still connected (by connection id, so an address learned mid-scan doesn't drop them; by label where the id isn't known);
   - drops items left with no source;
   - merges items with the same kind and name;
   - counts "found in N mails" itself, as distinct sources;
   - stores the items as `proposed` in `profile_candidates`, with one row per source in `profile_candidate_sources` (account label, connection id, type, provider id, the quote on the first);
   - clears the ref index, leaving the scan `extracting`.

   **Quotes are checked by the worker** (as built 2026-10-18), still inside the step that holds the previews, so nothing is checkpointed or stored. For each candidate, its quote is kept on every cited source whose own text contains it, and nulled everywhere else. The text is that source's from, subject and preview, or its title and location, one field at a time, as read and as escaped in the prompt. Matching ignores case, whitespace runs and Unicode compatibility forms (NFKC). Sources and candidates are never dropped here: a candidate whose quotes are all made up keeps its verified source counts and shows no quote. Only then is the scan marked `ready`, so the page never shows an unchecked quote. If a restart loses the previews between the report and the check, `finishScan` marks the scan `ready` with every quote dropped. A turn that ends without a report, a box error or a failed read marks the scan `failed`. The page then offers "Scan again".
6. **Private until confirmed.** Scans, candidates and sources are owner-only (forced RLS; inserts also require the parent scan or candidate to be the person's). The family sees nothing from them.
7. **Review and Save** (`/start/profile`; `/profile` after sign-up; Home says "Your profile is ready").
   - The page polls while the scan runs. The person can say Yes, Edit (same kind; it also confirms) or Remove each item.
   - Save affects confirmed items only:
     - **Children** become child profiles (`save_child_profile`, parents only). They are matched by name against the family, so a second parent's scan doesn't add them twice. On the family step they are already there and can be invited to their own chat.
     - **A partner** prefills the co-admin invite row on the family step. No invite is created at Save, because a token is shown only once.
     - **Every confirmed item** becomes a private memory fact (ADR-0008):
       - its sentence is rendered by code, and its status is `confirmed` and `vouched_by_user`;
       - its primary source is the person's own confirmation (`user_edit`, `user_direct`);
       - the mail or event it was found in is kept as evidence (`email`/`event`, trust `email`, with the quote);
       - work facts are in the no-guess `work` class;
       - an existing live fact with the same sentence is reused.
     - **A helper** has no family role (ADR-0021), so it is a memory fact only.
   - Saving again adds nothing twice.
8. **Automations.** These are routines on the person's own plan, from templates:
   - `school-mail-calendar`, `bills-due`, `trip-page` and `homework-check` are new, report-only (v1 templates read and message the person only), quiet when empty, with summaries that say plainly what waits for Phase 2: adding to the calendar by itself, trip pages and portals;
   - the 6pm summary is the existing `daily-summary` setting.

   School mail, bills and trip are on by default, homework check is off, and the summary follows the person's setting (on for parents). Save is idempotent per template.

   **Suggested only with a reason (2026-10-31, after a founder found the fixed list looked canned).** The summary is always offered. The others appear only when the scan gives a reason, or when the person already has that automation:
   - school mail and homework check: a child, school or school platform found and not removed;
   - bills: mail whose sender or subject looks like a bill (`profile_scans.bill_mails`, keyword count at the read);
   - trip page: mail or events that look like travel (`travel_items`), or an upcoming date naming a trip or holiday.

   While the scan is still reading, the section shows the summary and says more appear once the mail is read. Suggestions that appear later start at their default. The Automations page uses the same reasons (`apps/web/lib/suggest.ts`): "Suggested for you" lists only those with one, each saying why ("I saw bills in your mail."), and the rest sit under "More you can add".
9. **Deletion.** Removing an account (Connections, flow E7) deletes the scan's sources read from the connections removed, and the candidates left with none. The confirm screen counts them. Sources are keyed on the connection (`connected_account_id`, migration 0059), not its label: an account connected before its address was known is read under a stand-in label ("Gmail account 1a2b"), and the address fills in later. A reconnect moves sources from the connections it retires to the new one. Rows without a connection id (before 0059, or a connection deleted some other way, which sets it null) are matched by address. Saved memory facts and child profiles stay: the person confirmed them, and they can forget them in chat or remove them on Family. Deleting the account deletes everything (cascade).

We will not: read anyone else's mail, store mail content or the digest, offer the scan any read or write tool, share anything before the person confirms it, or create invites at Save.

## Consequences

- Positive: zero Otie tokens. The scan can only produce a typed, code-checked report. Nothing reaches the family or memory without a click. It reuses the readers, toolhost jobs, box turns and routines.
- Positive: the MCP call handler's new "offered only" check closes a gap for every run kind. Before, any tool could be called by name, even when it wasn't listed.
- Negative: extraction starts once the plan is connected (step 4). The profile step (step 5) usually shows progress for a minute or two, and people can carry on.
- Negative: one capped prompt (about 300 mail lines) can miss things in a busy inbox. The caps are a tuning knob (`SCAN_LIMITS`).
- Positive: an evidence quote is shown or kept only if code found it in a source the item cites. Otherwise the item stays, with its counts and no quote.
- Negative: the check is a normalised substring match, so a genuine quote the model paraphrased or trimmed oddly is dropped. A short quote (a single name) proves little beyond that the words appear in the source. Quotes are still shown as "where it was found", never as a fact.
- Negative: the prompt (headers and previews) is in the person's CLI session in their household box, like any routine that reads mail.
- Follow-ups: evals for extraction quality and injection resistance (Harshith); a per-account cap tuned on real inboxes; "Scan again" from Settings; a helper role, if product wants one.

## Validation

Tests:

- `packages/db/src/profile.test.ts`: RLS, the claim, deletion by account.
- `apps/web/lib/connections.test.ts`: removal deletes sources read under a stand-in label before the address was known, and after a reconnect.
- `packages/tools/src/profile.test.ts`: the paged read, the ids-only index, ref checks, merging, counting, removed accounts, sources kept on their connection when the address arrives mid-scan, tool gating.
- `apps/toolhost/src/server.test.ts`: the scan is offered and may call only `profile_report`, and the job reads only for the named person.
- `apps/worker/src/profile-scan.test.ts`: one turn with one tool on the person's own plan, fencing, the quote check (genuine kept, made up dropped with counts kept, a quote from the second cited source, a quote from an uncited mail), quotes dropped when the check is lost to a restart, no report, an empty read, a failed read, no plan, and a shared plan refused.
- `apps/web/lib/profile.test.ts`: review, save, dedupe, facts with evidence, routines, the partner prefill.
- `apps/web/e2e/profile.spec.ts` (Playwright, against a portal and its database).

Revisit if extraction quality is poor on real inboxes or prompts get too large for the plans' limits.

## References

- Otie MVP scope (locked 2026-10-16), Flow A step 5, Part 1 Job B, Part 6 "What I learned"
- `packages/db/src/schema/profile.ts`; migrations `0057_profile_scan.sql`, `0058_profile_scan_security.sql`, `0059_profile_source_connection.sql`; `packages/tools/src/profile/read.ts`, `packages/tools/src/tools/profile-report.ts`; `apps/worker/src/profile-scan.ts`, `apps/worker/src/profile-prompt.ts`, `apps/worker/src/profile-quotes.ts`; `apps/web/lib/connections.ts`; `apps/web/lib/profile.ts`, `apps/web/app/start/profile`, `apps/web/app/profile`
- Composio Gmail `GMAIL_FETCH_EMAILS` (`page_token`/`nextPageToken`) and Outlook `OUTLOOK_LIST_MESSAGES` (`top`/`skip`) tool schemas
