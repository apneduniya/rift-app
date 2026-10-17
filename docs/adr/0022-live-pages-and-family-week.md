# ADR-0022: Serve live pages from a stored page model at fixed, signed-in URLs, starting with Family Week

- **Status:** Proposed (built on feat/family-week, 2026-10-18; needs review by Harshith: data model, security boundary, toolhost jobs)
- **Date:** 2026-10-18
- **Deciders:** Harshith (data model, security); product calls are the founders' (Otie MVP scope, locked 2026-10-16)
- **Notion record:** to be logged
- **Related:** ADR-0002, ADR-0007, ADR-0010, ADR-0011, ADR-0019, ADR-0021; updates-and-pages research §3.9–3.12; Otie MVP scope Part 1 Job A, Flow B steps 9–10, Flow E2 step 4, Part 5 decision 6, Part 6 D

## Context

The MVP scope (locked 16 Oct) makes live pages one of the three jobs: "Only signed-in family members can open the page, and each person sees only what they may see. The page updates when the data changes, so Otie does not rebuild it for each question." Family Week (`/p/week`) is the first. It shows every member's calendars, gives every item one owner in that person's colour, flags clashes and pickup gaps, marks what Otie added, and has a "changed since you last looked" strip. A handover asks another member in their own chat; their yes changes the owner and the colour.

Until now Rift had only snapshot pages: `page_publish` stores a `ResultDoc` behind a random token (`/p/<token>`, 30 days, no session). That is right for sharing outside the family. It is wrong for a family dashboard: the link is the only key, so a forwarded link opens the page, and every question would build a new document. The founder's demo says the same: "Persist a structured page model, source timestamps and revision… one stable URL per page… A refresh failure retains the previous snapshot with a visible stale state."

Each connected account has a sharing choice (`family_items` or `busy_free`, ADR-0019). Nothing enforced it yet, because nothing read another member's calendar.

## Decision drivers

- A forwarded URL grants nothing. Membership and visibility are checked in Postgres on every read (ADR-0007), not in the portal.
- Busy/free accounts never show titles to anyone else, and switching an account to busy/free takes effect at once.
- No model and no tokens to keep the page current. Only the toolhost calls Composio (ADR-0019 §3).
- A failed read of one account never empties or breaks the page.
- Handovers and calendar writes go through the action policy (ADR-0010), like a chat turn.
- Token links keep working unchanged.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Stored, normalised items per family; fixed URL `/p/week` on the portal; reads through SECURITY DEFINER functions; refresh in the toolhost, scheduled by the worker | One source of truth for the page, the model and handovers; access in SQL; no model involved | New tables and functions; a job endpoint on the toolhost |
| B. Keep token pages and rebuild a `ResultDoc` per question | Nothing new | Forwarding a link shares the family's week; a model call per view; no owners or strip |
| C. Read calendars live on each page view | Always fresh | Composio calls per view, slow; the portal would call Composio for other people's accounts; no "last snapshot" when a read fails |
| D. Let the worker call Composio directly | No toolhost endpoint | Puts the Composio key in a second service, against ADR-0019 §3 |

## Decision

Option A.

1. **Routes.** Live pages have fixed segments on the portal. They are signed in, with the portal's own CSP and headers, plus `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`. The page title names no one, because chat apps build link previews. Token pages keep `/p/<token>`, their own stricter headers and no session. A static segment wins over the dynamic one, and a token is 32–64 random characters, so the two can't collide. The proxy matches exactly `/p/week`, never `/p/:path*`.
2. **Access.**
   - Signed out: sign-in, then back to the page. The return target is an allowlisted name (`?next=week`), sealed in the OAuth state cookie, so it can't become an open redirect.
   - Signed in: `/p/week` is always the viewer's own family's week. One family per person (ADR-0021), so a forwarded link can't show anyone else's.
   - Someone in no family sees "This page is private to its family."
   - Every read runs `app_private.week_items`, which checks the caller's membership. It returns only items on the calendars of people still in that family. It shows a title or place only while the account's current `sharing` is `family_items`; anything else comes back as `busy`. It shows an account's address only to its owner.
3. **Data model** (migrations 0046–0047). All tables are system-only: RLS forced, no policies, no grants.
   - `live_pages (household_id, kind)`: `revision` (bumped on every visible change), `refreshed_at`, `refresh_requested_at`, `refresh_claimed_at`. `kind` is `week` for now; the School and Trip pages add kinds.
   - `week_sources`: one row per member account, with `last_ok_at` and `last_error_at`. A source whose last read failed is stale, and its items are the last snapshot.
   - `week_items`: a normalised event with `starts_at`, `ends_at`, `all_day`, and its source (user, toolkit, account label, event id).
     - **Owner:** `owner_member_id`, null meaning the account owner. Also `previous_owner_member_id` and `owner_changed_at`, which drive "was Maya's" for 24 hours.
     - **Otie's mark:** `otie_source` ("Maya's voice note").
     - **Timing:** `first_seen_at`, `changed_at` (title, place, time, owner, or removal), `seen_at` (per-item freshness) and `removed_at`.
     - A busy/free account's events are stored without title or place.
   - `week_views`: when each member last opened the page, for the strip. Views within 10 minutes of each other keep the earlier comparison.
   - `week_otie_events`: events `calendar_add_event` created, with source and owner.
   - `week_handovers` and `week_suppressed`.
4. **Refresh.** The worker's `week-sweep` (DBOS, every minute) claims families due a refresh and accepted handovers due a calendar move.
   - A family is due when someone asked (the page's Refresh, or a page or model read older than 15 minutes), or every 15 minutes while anyone in it has messaged Otie or opened the page in the last 24 hours.
   - Each job goes to the toolhost's `POST /jobs` with a short-lived service token (HS256, audience `rift-toolhost-jobs`). A turn token is refused there, and a service token can't call MCP.
   - The toolhost reads every member's calendar accounts through the same reader as `calendar_events`: the primary calendar, at most 100 events, no paging yet. The window runs from yesterday to nine days ahead, in the admin's time zone. It stores each account as its owner (`week_store_account`).
   - A failed read only marks the source. A good read upserts what it saw and marks the rest of that account's window as removed.
   - No model is involved.
5. **Derived view, "for now".** These are pure functions in `@rift/core` (`weekFlags`, `freeParents`), shared by the page and the model.
   - A **clash** is two timed items of the same owner that overlap.
   - A **pickup gap** is a clash where one of the items is a pickup or drop-off (by title), or a pickup owned by a child.
   - "Free" means a parent with nothing overlapping.
6. **Handover.**
   - `family_week_ask_handover` uses `whatsapp.send` with the member as recipient, so the asker approves on a card.
   - Code checks that the member has messaged Otie (`week_member_reachable`), then passes that to the policy as a fact.
   - The ask goes to the member's own chat through the outbox, with the "Take it" / "Not now" choices, and the reply-first gate still applies.
   - The gateway takes the answer by code, as in Flow E6. The labels always count; "yes", "1", "no" and "2" count only right after the ask; "ok" and 👍 never do.
   - On a yes the owner changes and both people are told.
   - A child profile has no chat, so parents give it items directly. Admins, co-admins and the item's owner can also change the owner from the page. Busy blocks have no owner to change.
7. **Calendar write-through.**
   - An accepted handover of an event on someone else's calendar is moved by a toolhost job, through `callTool`, as each person in their own private chat. The event is added to the new owner's calendar (their family-shared one first), which is `calendar.write_own`, done. It is then removed from the old owner's calendar. Deleting always asks first, so the old owner gets a card.
   - The item follows the new event at once, and the old copy is suppressed, so a refresh can't make a second item.
   - Changing an owner from the page changes only the owner and colour, not calendars.
8. **Model.** `family_week_summary` reads the stored week for the asking member, in private chats only. Its output is untrusted (other members' titles), it returns the page link (`PUBLIC_URL/p/week`), and it asks for a refresh when the data is stale. `calendar_add_event` takes an optional `source` and `for_member`, and every event it adds is marked as Otie's. The prompt gains two lines.

## Consequences

- Positive: forwarding the link shares nothing; busy/free is enforced in SQL; the page and the model see the same stored week; a broken account shows as stale instead of emptying the page; zero model tokens to keep it current.
- Positive: the engine (`live_pages`, sources, revision, views) is ready for the School and Trip pages.
- Negative:
  - Calendar data of family-shared accounts is now stored in Postgres, not only read on demand. It is deleted with the account (cascade), and items over two weeks old are dropped at each refresh.
  - Freshness is at best about a minute after a request, and 15 minutes in the background.
  - A handover's calendar move uses synthetic "interactive" claims for code-driven runs. It is never tainted, because no model reads anything.
- Follow-ups:
  - Owner colour on the shared family calendar (Google event colour, Outlook category).
  - Paging, and calendars other than the primary.
  - Email sign-in (`/signin/email`) doesn't carry `?next=week` yet.
  - The 6pm summary reads the same week.
  - A "deletes what it read" sweep when an account is removed (ADR-0019 E7) must also clear its week items and sources.

## Validation

Tests that must keep passing:
- `packages/db/src/week.test.ts`: cross-family denial, busy/free redaction and switching, stale sources, owners, the handover round trip, suppression after a move, Otie marks, the strip and refresh claims.
- `packages/tools/src/week.test.ts`: the refresh with fake apps, the summary, card → yes → answer → calendar move → refresh still shows one item "was Maya's".
- The gateway's handover answers, the toolhost's `/jobs` refusing turn tokens, the portal's page data, and `apps/web/e2e/week.spec.ts`.

Revisit if Composio cost per family exceeds the ADR-0019 budget, or if families ask for live pages shared outside the family. Those stay token pages.

## References

- [updates-and-pages research](../research/updates-and-pages.md) §3.9–3.12
- Founder frontend README, "Living pages" and "Access"
- Migrations `0046_live_pages.sql`, `0047_live_pages_security.sql`; `packages/db/src/week.ts`; `packages/core/src/week.ts`; `packages/tools/src/week/`; `apps/web/app/p/week/`
