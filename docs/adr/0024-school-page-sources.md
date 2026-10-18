# ADR-0024: Build the School page from calendar links, school mail and chat files, with a sealed, SSRF-guarded calendar fetcher

- **Status:** Proposed (built on feat/school-page, 2026-10-18; needs review by Harshith: data model, security boundary, the new run kind)
- **Date:** 2026-10-18
- **Deciders:** Harshith (data model, security); product calls are the founders' (Otie MVP scope, locked 2026-10-16)
- **Notion record:** to be logged
- **Related:** ADR-0005, ADR-0007, ADR-0010, ADR-0014, ADR-0016, ADR-0019, ADR-0021, ADR-0022; Otie MVP scope Job B, Flow E5, Part 6 D, Part 7 "First: the ways in that need no portal login"

## Context

Job B is "How is Aarav doing at school?": a short answer in chat and a live page per child (`/p/school/:child`) with what's due, late, tests, forms to sign and grades, each with its source and "updated X ago". A child sees only their own page; parents see every child (ADR-0021). The scope says to start with the ways in that need no portal login: guardian summaries and platform notices in the parents' own mail, calendar links (ICS/webcal) a parent pastes once, and photos or PDFs sent to Otie. Portal logins (Vault, Singpass checks) come later; the "needs a login check" state is not part of this.

A calendar link is a bearer secret (whoever holds it reads the calendar) and makes Otie fetch a URL a person chose, which is a server-side request forgery risk. School mail is untrusted content that has to be read by a model.

## Decision drivers

- Who sees which child is decided in Postgres on every read (ADR-0007), never in the portal.
- Zero Otie-paid tokens (ADR-0005): calendar links need no model; mail is read on the parent's own plan.
- Untrusted mail can't make Otie do anything but file school items (ADR-0010).
- A pasted link can't reach anything inside our network, and is never shown again.
- Reuse the live pages engine (ADR-0022): stored items, revision, refresh claims, stale sources.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Stored items per child and source; links sealed at rest and read by a toolhost job behind an SSRF guard; mail found by rules, read in an isolated box turn with one tool | Same engine as Family Week; access in SQL; no model for links; mail costs the parent's plan only when there is new school mail | New tables, a run kind and a job |
| B. Read mail and links live on each page view | Always fresh | Slow; the portal would fetch arbitrary URLs and call Composio; no last snapshot |
| C. Give the chat model a "fetch this calendar URL" tool | Little code | A tool that fetches URLs (conventions §4 forbids it); the link in model arguments; SSRF from chat |
| D. Have the model triage the whole inbox | Finds more | Sends every email through the model; cost; much wider untrusted input |

## Decision

Option A.

1. **Data** (migrations 0060–0061; 0066–0067 as built 2026-10-18). System-only tables (RLS forced, no policies, no grants):
   - `school_feeds`: a child's calendar link as an `@rift/crypto` envelope bound to `{table, id, household, child}`, a SHA-256 of family id and URL (no duplicates), the host (the only thing ever shown), last good and failed read. At most 5 per child.
   - `school_items`: one row per child, source (`calendar`, `mail`, `chat`) and external id: kind (`assignment`, `test`, `form`, `announcement`, `grade`, `event`), title, subject, due/at, status (`due`, `late`, `done`, only when the source says so), grade, where a parent signs ("Parents Gateway"), source label, link and whose mailbox or chat it came from.
   - `school_mail_seen`: which emails each parent's runs have read (each read once; a run that ended without reading frees them; three tries at most), with the mailbox's label and the connection it was read from (`connected_account_id`).
   - `live_pages` gains kind `school` (refresh and revision per family).
2. **Access.** `school_children`, `school_items`, `school_feeds_state`: parents (admin, co-admin) see every child of their family; a child with a phone only themself; anyone else gets `not_allowed`. An email's link opens only for the parent whose mailbox it is in. Only parents add or remove links. A child may file items only for themself, only from their own chat.
3. **Calendar links.** A parent pastes one in Family settings (the portal seals it) or in chat (`school_calendar_link`; the URL is taken by code from the parent's own, non-forwarded message, never from tool arguments, and is never echoed). The worker's `school-sweep` claims families due (asked for, or daily) and runs the toolhost job `school_refresh`, which opens each link with the key and fetches it:
   - https only (`webcal://` becomes `https://`), default port, no user info, a host name (no IP literals);
   - every address the name resolves to must be public (Node `BlockList`: loopback, RFC 1918, CGNAT, link-local, multicast, reserved, ULA, IPv4-mapped/translated, NAT64, 6to4), checked in the socket's own `lookup`, so DNS can't change between check and connect;
   - at most 3 redirects, each checked again; one 10 s budget; 2 MB; no decompression.
   It parses with ical.js (MPL-2.0, unmodified): RRULE/RDATE/EXDATE and RECURRENCE-ID overrides, bounded by the window (a week back, 120 days ahead) and an iteration cap; times by IANA TZID, else the feed's VTIMEZONE, else the family's zone; all-day dates in the family's zone. Kind comes from the title (`kindFromText`). A failed read keeps the last items, shown as not updated. No model.
   - Key: `SCHOOL_FEED_KMS_KEY_ID` (KMS) or `SCHOOL_FEED_DEV_KEY` outside production; held by the portal and the toolhost only. Unset: calendar links are off.
4. **School mail.** After the refresh, the worker runs `schoolMailRun` per parent:
   - the toolhost job `school_mail` lists recent mail in each connected Gmail/Outlook (a Gmail query built from the rules), keeps what `schoolMailMatch` says is school mail (sender domain first: Google Classroom, ManageBac, Seesaw, Toddle, Firefly, iSAMS, MOE/Parents Gateway with its name in the subject, `edu.sg` schools; then clear school subjects), notes up to 8 unread ones and returns their text. Nothing is stored but the email's id, label and link.
   - No new school mail: no model call.
   - Otherwise one box turn on the parent's own plan (never a plan another parent shares), with run kind `school_mail`: a fresh session, its own empty folder (`members/<uuid derived from the parent id>`, so file tools reach nothing else; a UUID because the box helper only accepts one, ADR-0026, live run 2), sizing hint `long_job`/`standard`, the emails fenced as untrusted, and exactly one tool, `school_mail_items` (children and emails by short refs, dates as local strings converted by code). `callTool` refuses any other tool in that run and `school_mail_items` in any other run; the toolhost offers only that tool. The fetch and the box call are one durable step, so mail text isn't checkpointed.
5. **Chat files.** `school_file_items` files what the model read from a photo or PDF in the current turn (ADR-0014) onto a child's page; the source is that message, found by code.
6. **Page and chat.** `/p/school/:child` (first-name slug, or the member id when two children share it) on the portal with ADR-0022's headers and access rules (`?next=school-<key>` after sign-in; the title names no one). Items from several sources merge when read (child, title, local day; most specific kind; done over late over due); late only when a source said so. `school_summary` answers in chat with the page link; a child always gets their own page.
7. **Policy.** Filing items and saving a link are `note.write` (internal, auto). A `school_mail` run maps to an unattended run whose manifest is `note.write` only. No new capability.

## Consequences

- Positive: links need no password and no model; access is in SQL; a broken link keeps its last read; mail costs the parent's own plan, only when there is something new; injected mail can at worst file wrong items on a page the family sees, with its source.
- Negative:
  - A link pasted in chat stays in plain text in that message (`messages.text`) and reaches the model's context once. Redacting it after saving is a follow-up to decide.
  - Mail rules are data, not verified against real Parents Gateway or newsletter accounts yet (scope Part 7 asks for a real parent account). Outlook bodies come from Graph's list response; Gmail's from `messageText`; both unverified against live Composio output.
  - School items are stored in Postgres (titles, grades from mail). They are deleted 60 days after they are due, and with the child or the family. Items read from a parent's mailbox also go when that parent leaves the family (ADR-0021) or removes the mailbox (below).
- Follow-ups: portal logins and "needs a login check" (Vault, ADR-0017); class and tuition WhatsApp groups; parents' voice notes; a per-family switch for reading school mail.

## As built: removing a mailbox (2026-10-18, migrations 0066–0067)

School mail is keyed on the connection, as Family Week (ADR-0022) and the profile scan (ADR-0023 §9) are. A mailbox connected before its address was known is read under a stand-in label ("Gmail account 1a2b"), and the address fills in later.

- The mail run passes each email's connection to `school_mail_note`, which records it and skips an email whose connection is gone (removed mid-run) or isn't the parent's own for that app. An email the same connection stored under another label is relabelled, not read again.
- Removing the mailbox (Connections, flow E7) deletes the School items filed from mail read from the removed connections, then those mail rows (`school_forget_account`, before the connection rows go; rows without a connection, from before 0066, match by address). The confirm screen counts those items (`school_account_item_count`). A reconnect moves the rows to the new connection (`school_repoint_connection`).
- `school_file_items` files mail items only from an email the parent's run noted whose mailbox is still connected. It takes a key-share lock on the connection, and removal locks the connection rows first, so a filing either finishes before the removal's delete (which then sees its items) or finds the mailbox gone and files nothing.
- The 90-day prune of `school_mail_seen` (`school_refreshed`) keeps the rows items still come from, so removal always finds those items.
- Items filed from chat and calendar links aren't tied to a mailbox and stay.

## Validation

- `packages/core/src/school.test.ts` (links, mail rules, merging, sections), `packages/tools/src/school/ics.test.ts` (recurrence, all-day, zones, endless rules), `packages/tools/src/school/fetch.test.ts` (address blocking, lookup, redirects, caps), `packages/crypto/src/school-feed.test.ts`.
- `packages/db/src/school.test.ts` (parent/child/outsider, links, stale reads, mail runs, mail keyed on the connection: relabelled when the address arrives, a foreign or gone connection skipped, a mail row kept past 90 days while an item comes from it, filing refused for a made-up or removed email, deletion by connection), `apps/web/lib/connections.test.ts` (removing a mailbox deletes the School items read under a stand-in label, and after a reconnect), `packages/tools/src/school.test.ts` (link from chat, refresh, file from a photo, summary per viewer, mail run end to end with a fake mailbox), `apps/toolhost/src/server.test.ts` (one tool in a mail run), `apps/worker/src/school-mail.test.ts` (fencing), `apps/web/lib/school.test.ts` and `apps/web/e2e/school.spec.ts`.

Revisit if families want items from portals the links miss (Vault), or if mail runs cost too much of a parent's plan.

## References

- Otie MVP scope (locked 2026-10-16): Job B, Flow E5, Part 6 D, Part 7
- Google Classroom help, "About guardian email summaries": missing work, upcoming work, class activity; no grades
- RFC 5545; ical.js (Mozilla, MPL-2.0)
- Migrations `0060_school_page.sql`, `0061_school_page_security.sql`, `0066_school_mail_connection.sql`, `0067_account_removal_security.sql`; `apps/web/lib/connections.ts`; `packages/db/src/account-data.ts`; `packages/db/src/school.ts`; `packages/tools/src/school/`; `packages/tools/src/tools/school.ts`; `apps/worker/src/school-*.ts`; `apps/web/app/p/school/`
