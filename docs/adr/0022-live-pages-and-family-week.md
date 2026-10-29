# ADR-0022: Serve live pages from a stored page model at fixed, signed-in URLs, starting with Family Week

- **Status:** Accepted (Adarsh, 2026-10-18). Records the locked scope (live pages for family members only) and Adarsh's 18 Oct decisions: one yes per handover, owners see their own busy/free titles, page changes are handovers. Amended (Adarsh, 2026-10-21): handed-over events stay family items. Amended (Adarsh, 2026-10-22): no owner colour on busy/free calendars, only the calendar's owner makes an item private, the previous owner gets one chat line, events Otie adds are not family items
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
   - Signed out: sign-in, then back to the page. The return target is an allowlisted name (`?next=week`), sealed in the OAuth state cookie (Google, Microsoft) or carried as a form field and checked again (email code, 2026-10-18), so it can't become an open redirect.
   - Signed in: `/p/week` is always the viewer's own family's week. One family per person (ADR-0021), so a forwarded link can't show anyone else's.
   - Someone in no family sees "This page is private to its family."
   - Every read runs `app_private.week_items`, which checks the caller's membership. It returns only items on the calendars of people still in that family. It shows a title or place only while the account's current `sharing` is `family_items`, or to the account's own owner (like Google or Outlook, 2026-10-18); anything else comes back as `busy`. Each item says whether it is `shared` with the family. It shows an account's address only to its owner.
3. **Data model** (migrations 0046–0047; 0050–0052 and 0062–0063 as built 2026-10-18). All tables are system-only: RLS forced, no policies, no grants.
   - `live_pages (household_id, kind)`: `revision` (bumped on every visible change), `refreshed_at`, `refresh_requested_at`, `refresh_claimed_at`. `kind` is `week` for now; the School and Trip pages add kinds.
   - `week_sources`: one row per member account, with the connection it is read from (`connected_account_id`), `last_ok_at` and `last_error_at`. A source whose last read failed is stale, and its items are the last snapshot.
   - `week_items`: a normalised event with `starts_at`, `ends_at`, `all_day`, and its source (user, toolkit, account label, the connection read (`connected_account_id`), event id).
     - **Owner:** `owner_member_id`, null meaning the account owner. Also `previous_owner_member_id` and `owner_changed_at`, which drive "was Maya's" for 24 hours.
     - **Otie's mark:** `otie_source` ("Maya's voice note").
     - **Timing:** `first_seen_at`, `changed_at` (title, place, time, owner, or removal), `seen_at` (per-item freshness) and `removed_at`.
     - A busy/free account's titles and places are stored (since 2026-10-18, so its owner sees them) and returned to nobody else; a title change there doesn't move `changed_at`.
     - **Calendar colour:** `calendar_colour` and `calendar_colour_note`, the owner colour last written to the event (or skipped, and why).
   - `week_views`: when each member last opened the page, for the strip. Views within 10 minutes of each other keep the earlier comparison.
   - `week_otie_events`: events `calendar_add_event` created, with source and owner.
   - `week_handovers` (with whose yes it waits for, `answer_member_id`, and the asker's `approval_id` with the event it covers removing: `remove_source_user_id`, `remove_toolkit`, `remove_account`, `remove_external_id`) and `week_suppressed`.
4. **Refresh.** The worker's `week-sweep` (DBOS, every minute) claims families due a refresh and accepted handovers due a calendar move.
   - A family is due when someone asked (the page's Refresh, opening the page with data older than 3 minutes, a model read older than 15 minutes, Otie adding, moving or removing a calendar event, a calendar connection becoming usable, or someone with a calendar joining), or every 15 minutes while anyone in it has messaged Otie or opened the page in the last 24 hours (as built 2026-10-29, migration 0106).
   - An ask made while a read runs outlives that read, so a change the running read missed is read next.
   - While a read is asked for or running, the open page reloads its data every few seconds (for up to three minutes) and its Refresh spins; a calendar not yet read shows "Reading your calendar…", not an empty week.
   - Each job goes to the toolhost's `POST /jobs` with a short-lived service token (HS256, audience `rift-toolhost-jobs`). A turn token is refused there, and a service token can't call MCP.
   - The toolhost reads every member's calendar accounts through the same reader as `calendar_events`: the primary calendar, at most 100 events, no paging yet. The window runs from yesterday to nine days ahead, in the admin's time zone. It stores each account as its owner (`week_store_account`).
   - A failed read only marks the source. A good read upserts what it saw and marks the rest of that account's window as removed.
   - No model is involved.
5. **Derived view, "for now".** These are pure functions in `@rift/core` (`weekFlags`, `freeParents`), shared by the page and the model.
   - A **clash** is two timed items of the same owner that overlap.
   - A **pickup gap** is a clash where one of the items is a pickup or drop-off (by title), or a pickup owned by a child.
   - "Free" means a parent with nothing overlapping.
6. **Handover.**
   - `family_week_ask_handover` uses `whatsapp.send` with the member asked as recipient, so the asker approves on a card. With the asker's own name it is "I'll take it": the current owner is asked instead ("Give it" / "Keep it"); when the event is on the owner's own calendar the ask adds "If you say yes, it moves from your calendar to theirs." Asking the same person again while the ask is open sends nothing new.
   - Code checks that the member has messaged Otie (`week_member_reachable`), then passes that to the policy as a fact.
   - The ask goes to the member's own chat through the outbox, with the "Take it" / "Not now" choices, and the reply-first gate still applies.
   - The gateway takes the answer by code, as in Flow E6. The labels always count; "yes", "1", "no" and "2" count only right after the ask; "ok" and 👍 never do.
   - On a yes the owner changes and both people are told.
   - A child profile has no chat, so parents give it items (or take its items) directly. Busy blocks, and the owner's own busy/free items, have no owner to change.
   - From the page (2026-10-18), "Give to …" and "I'll take it" are the same handover: a signed portal action (`week_handover`) that the toolhost runs with `approveByClick`, so the click is the asker's yes, recorded as an approval answered on the portal. Admins, co-admins and the item's owner can give; anyone in the family can ask to take. The old direct `week_set_owner` is gone.
7. **Calendar write-through.**
   - An accepted handover of an event on someone else's calendar is moved by a toolhost job, through `callTool`, as each person in their own private chat. The event is added to the new owner's calendar (their family-shared one first), which is `calendar.write_own`, done. It is then removed from the old owner's calendar. Deleting always asks first, so the old owner gets a card, unless the calendar's owner already said yes to exactly that removal: they asked for the handover, or they answered "Give it" to someone's "I'll take it" (see "As built: follow-ups").
   - The item follows the new event at once, and the old copy is suppressed, so a refresh can't make a second item.
   - A change made from the page moves calendars the same way (it is the same handover).
8. **Model.** `family_week_summary` reads the stored week for the asking member, in private chats only. Its output is untrusted (other members' titles), it returns the page link (`PUBLIC_URL/p/week`), and it asks for a refresh when the data is stale. `calendar_add_event` takes an optional `source` and `for_member`, and every event it adds is marked as Otie's. The prompt gains two lines.

## Consequences

- Positive: forwarding the link shares nothing; busy/free is enforced in SQL; the page and the model see the same stored week; a broken account shows as stale instead of emptying the page; zero model tokens to keep it current.
- Positive: the engine (`live_pages`, sources, revision, views) is ready for the School and Trip pages.
- Negative:
  - Calendar data of connected accounts is now stored in Postgres, not only read on demand: family-shared accounts' titles, and since 2026-10-18 busy/free accounts' titles too (shown only to their owner). It is deleted as soon as the calendar connection is removed, and items over two weeks old are dropped at each refresh.
  - Freshness is at best about a minute after a request, and 15 minutes in the background.
  - A handover's calendar move uses synthetic "interactive" claims for code-driven runs. It is never tainted, because no model reads anything.
- Follow-ups:
  - Paging, and calendars other than the primary.
  - The 6pm summary reads the same week.
  - Done 2026-10-18: owner colours on the calendars, `?next=week` for email sign-in, clearing an account's items when it is removed (see "As built: follow-ups").

## As built: follow-ups (feat/phase1-followups, 2026-10-18)

Adarsh's decisions of 2026-10-18, built in migrations 0050–0052. **Needs review by Harshith:** storing busy/free titles is a data-model and security-boundary change (§2–3 above).

- **One yes for a handover.** The asker's approval of `family_week_ask_handover` (their card, or their click on the page) is stored on the handover (`approval_id`). When the event is on the asker's own calendar and goes to someone else, the card says "it moves to their calendar and comes off yours", and the event at that moment is stored with it (`remove_*`). After the other person's yes, the toolhost adds the event to the new owner's calendar and then removes the old copy through `runCovered` (ADR-0010 as built, "covered by approval"): the approval must be the asker's, for this tool and carried out; the prepared delete must be exactly the stored event and account and reach nobody (no guests); `decide()` then gets a once grant derived from the approval for that exact action. The removal is claimed and recorded as `covered:handover-remove:<handover>` against the approval, so it runs at most once.
- **"Give it" is the owner's one yes** (Adarsh, 2026-10-18). For "I'll take it" on an event on the current owner's own calendar, the ask in their chat says it moves from their calendar to the taker's. Their yes ("Give it", or a short "yes"/"1" right after the ask, which the gateway treats the same) is then their consent for removing exactly that event: `week_answer_handover` records it as an approval answered in chat (`answer_approval_id`; tool `family_week_answer_handover`, capability `calendar.delete_own`, state `executed`, shown in their Approvals history as "Give “…” to …? It moves to their calendar and comes off yours.") and captures the event as it is at the answer (`remove_*`). Only when the answerer is the calendar's owner (`week_items.source_user_id`, not the item's owner), the event is shared and it actually moves. The toolhost removes it through the same `runCovered` path: the approval must be the owner's, for `family_week_answer_handover` and carried out; the prepared delete must be exactly the captured event and account and reach nobody; `decide()` gets the derived once grant; recorded as `covered:handover-remove:<handover>` against that approval, so it runs once. The two cases are disjoint (a give: the asker owns the calendar; a take: the answerer does).
- In every other case the calendar's owner still gets a card: a parent handing over an event on someone else's calendar (neither the parent's yes nor the new owner's covers it), an event with guests by the time of the move, or a stored event that no longer matches.
- **The page = the chat.** "Give to …" and "I'll take it" send the `week_handover` portal action; the toolhost runs the tool with `approveByClick` (the click is the yes, recorded as an approval answered on the portal) and answers in plain words. Hidden when the portal can't reach the toolhost (`PORTAL_ACTION_KEY` unset).
- **Answering an ask on the portal** (Otie UI WP1/WP5, 2026-10-21; migration 0090). Home's "Asked of you" and the Family Week drawer show the open asks waiting for the viewer's yes (`week_my_asks`, the list variant of `week_open_handover`, current user only) with "Take it" / "Not this time" (a take: "Give it" / "Keep it"). They send the `week_handover_answer` portal action; the toolhost checks the ask is open and the viewer's, then calls `week_answer_handover` as the gateway does, with the same words to the asker (`handoverAnswerMessages`, @rift/core; since 2026-10-22 the gateway calls it too, so the two can't drift, adding only the page link to a yes). It is the person's own answer, the same as the chat's buttons, so no card. A "Give it" from the portal is recorded as answered on the portal (`p_via`; the gateway's five-argument call stays `chat`). Family Week marks items with an open ask ("asked Arjun", "Waiting for Arjun") from `week_open_asks` (ids only, the viewer's own family). Home's "N changes since you looked" reads the last view without recording one (`week_last_seen`). There is still no "Mark as seen" or "Cancel the ask" (integration doc C14).
- **Busy/free for the owner.** Titles are stored for every account; `week_items` shows them to everyone only while the account is shared as family items, and always to its owner. `shared` on each item gates handovers; `week_open_handover` and `week_handover_sync_info` show a title only while shared.
- **Owner colours on the calendars.** Items with an explicit owner (a handover, the page, Otie's "for") on an account shared as family items get the owner's colour on their event, once per owner or colour change, during the family's refresh and after it is recorded (at most 10 per refresh, as the calendar's owner through `callTool`). Google: `color_id` nearest to the member colour in the calendar's own palette (`GOOGLECALENDAR_COLORS_GET`), `send_updates: none`. Outlook: a category "Otie · <first name>" (created with a preset mapped by name, since Graph publishes no RGB values; recoloured if the member changes colour) replacing only Otie's categories on the event. Never for events with guests: skipped and noted (`calendar_colour_note = has_guests`). A failed write is noted too and not retried until the owner or colour changes. `calendar_set_event_colour` is a job-only tool (`JOB_TOOLS`), never offered to the model; `calendar.write_own`. Events implicitly owned (on their own person's calendar) are left as they are.
- **Removing an account** clears its Family Week items, sources and marks as soon as its calendar connection is gone (even if another app on the address couldn't be removed yet), and bumps the page.
- **Keyed on the connection** (migrations 0062–0063, as for the profile scan in ADR-0023 §9). A calendar connected before its address was known is read under a stand-in label ("Google Calendar account 1a2b"), and the address fills in later. Matching on the label left those items behind when the account was removed. Now:
  - `week_sources` and `week_items` record the connection they were read from (`connected_account_id`, set null if the connection goes some other way). The refresh passes it to `week_store_account`, which accepts only the caller's own connection for that app.
  - A read under a new label for the same connection first relabels what it stored: items, the source, Otie's marks, suppressions and the event a handover covers removing. So the page never shows the same event twice, and owners and handovers carry over.
  - Removal (`week_forget_account`, before the connection rows go) and the confirm screen's count (`week_account_item_count`) match the removed connections' ids. Rows without one (before 0062) match by address. Otie's marks and suppressions go under every label those rows had.
  - A reconnect moves the rows from the connections it retires to the new one (`week_repoint_connection`).
  - A calendar removed while a refresh reads it is skipped (migration 0067): `week_store_account` stores nothing and returns null when its connection is gone, and the refresh lists it under `gone` (toolkit and connection id) in its result instead of failing. The store holds a key-share lock on the connection and removal locks the connection rows first, so a store either finishes before the removal's delete (which then sees its rows) or finds the connection gone.

## Amendment: handed-over events stay family items (Adarsh, 2026-10-21)

**Decision (Adarsh, 2026-10-21; built on `feat/handover-family-item`, migrations 0091–0092).** Live run 3 found that a handed-over event could not be handed back. Mei handed "Aarav swim pickup" to Daniel, and on his yes it moved onto his calendar. That calendar shares busy/free only, so the event became a private "Busy" block, and Otie refused Daniel's ask to hand it back. Decision: **a handed-over event stays a family item.** This supersedes §2's "busy" rule and the "shared" gate in §6 and "As built: follow-ups" for these items only.

- **Marked on acceptance.** `week_change_owner` sets `week_items.family_item`. It runs on a yes to an ask and on a parent's direct change for a child profile. The migration also marks items already handed over (`owner_changed_at` set).
- **Matched by the event, not the title.** The mark lives on the item's row, which follows the event:
  - after the move, `week_handover_synced` points the row at the new calendar and the provider's new event id;
  - re-reads, relabels and reconnects match that id;
  - a relabel that drops a duplicate copy keeps the mark on the copy that stays.
  So the mark survives every re-sync. A different event with the same title is not a family item.
- **What a family item gets.** Every item-level check that asked "is this account shared as family items right now?" now asks `week_item_shared`: "is it a family item, or is its account shared?" A family item therefore:
  - shows in full (title, place) to everyone in the family on the page and to the model, whatever its calendar's sharing level (`shared` is true, and `family_item` is returned);
  - can be handed on or handed back by the same rules as any shared item (`week_ask_handover`), with its title in the ask (`week_open_handover`, and Home's "Asked of you", `week_my_asks`) and in the move (`week_handover_sync_info`);
  - is covered by the owner's "Give it" for the removal from their calendar, as for a shared event (the six-argument `week_answer_handover` from migration 0090, which the chat's five-argument wrapper and the portal both call);
  - has its title changes counted on the "changed" strip (`week_store_account`).
- **Not changed.** The new owner's other events keep their calendar's sharing level, so busy/free stays busy/free. Owner colours are still written only to calendars shared as family items (`week_colours_due` is unchanged). If the owner deletes the event on their calendar, the item is removed as usual. Removing the account deletes the item.
- **Making it private again.** `week_make_private(item)` (`makeWeekItemPrivate`) can be called only by the owner of the calendar the event is on. It clears the mark, so the event goes back to that calendar's sharing level. It also expires any open asks for the item and bumps the page. A later handover marks the item again. **Wired on the page** (2026-10-22, `feat/otie-ui-wiring`): the Family Week item drawer shows a "Family item" badge on these items, and "Make private" to the owner of the calendar it is on (`WeekCard.mine`), behind a confirm worded from that calendar's sharing level (busy/free: the family sees it as busy again; family items: still in full). It sends the `week_make_private` portal action; the toolhost runs `makeWeekItemPrivate` as the viewer (`withUser`, no card: it only narrows what the family sees). Since 2026-10-22 it tells the previous owner in one line (below). The chat has no wiring, by decision.
- **Decided (Adarsh, 2026-10-22; built on `feat/decisions-oct22`, migration 0104).** The amendment's open questions, settled:
  - **No owner colour on busy/free calendars.** A family item on a busy/free calendar does not get the owner's colour on the event. Colours are still written only to calendars shared as family items (`week_colours_due`, unchanged). This already held; a test now pins it.
  - **Only the calendar's owner can make an item private.** The new owner has no say, because the calendar's owner could always have deleted the event. This already held (`week_make_private` matches `source_user_id`).
  - **The previous owner gets one chat line.** When an item is made private, the person who had it before the last handover (`previous_owner_member_id`) is told once in their own chat: "Arjun made “Swim pickup” (Thu 22 Oct, 4 pm to 4:30 pm) private. It's no longer a family item, so Family Week shows it the way Arjun's calendar is shared." (`madePrivateMessage`, @rift/core).
    - The toolhost reads the wording facts first (`week_private_notice`: title, times, the maker's first name, the previous owner's time zone; caller is the calendar's owner only).
    - It then calls `week_make_private(item, outbox_id, payload)`. That function writes the outbox row only as part of the change itself (family item to private), and only if the previous owner is a chat member (not a child profile), is not the caller, is still in the family, and has messaged Otie first (`week_member_reachable`, ADR-0002, ADR-0015). It checks all of this again, so it is not a general way to message someone.
    - The row is keyed `week-private:<item>:<owner change>`, so each handover is told at most once. The one-argument function is gone.
  - **Events Otie adds are not family items.** `calendar_add_event`'s "for" sets an owner and Otie's mark, but not `family_item`. On a busy/free calendar such an event stays busy to the rest of the family. Only an accepted handover (`week_change_owner`) makes a family item. This already held; a test now pins it.
  - **"Make private" is portal-only** (website choice, recorded 2026-10-22). No tool or chat path calls it.

## As built: the School page (feat/school-page, 2026-10-18)

The second live page reuses this engine; its sources and their security are [ADR-0024](0024-school-page-sources.md).

- `live_pages` kind `school`: one refresh state and revision per family (every child's sources are read together). The worker's `school-sweep` claims families due (asked for, or daily, not every 15 minutes: school data changes slowly) and runs the toolhost job `school_refresh`.
- `/p/school/:child` (a first-name slug, or the member id when two children share it) gets the same treatment as `/p/week`: the proxy matches exactly that segment, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, a title that names no one, and after sign-in `?next=school-<key>` (a slug or a member id only, never a URL).
- Access differs from Family Week: not the whole family, but parents for every child and a child only for themself (`school_children`, `school_items`).

## As built: the Trip page (feat/trip-page, 2026-10-21)

The third live page reuses this engine; its model, sources and limits are [ADR-0029](0029-trip-page.md).

- `live_pages` kind `trip`: one revision per family, bumped by any change to any of its trips. There is no refresh sweep: trips change when someone files a booking (in chat, or the `trip-page` routine), not on a schedule.
- `/p/trip/:id` (a UUID only) gets the same treatment as `/p/week`: the proxy matches exactly that segment, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, a title that names no one, and after sign-in `?next=trip-<uuid>`.
- Access is family-wide, like Family Week. A booking reference is shown only to parents and to the person it came from.

## Validation

Tests that must keep passing:
- `packages/db/src/week.test.ts`: a calendar read under a stand-in label, relabelled when the address arrives (one copy, Otie's mark and owner kept), another person's connection refused, and deletion by connection id; cross-family denial, busy/free redaction and switching (owner sees own titles), stale sources, owners only through handovers, give and take, the approval binding, idempotent re-asks, titles of asks only while shared, owner colours due, the handover round trip, suppression after a move, Otie marks, the strip and refresh claims. Family items (2026-10-21):
  - a taken item on a busy/free calendar is shown in full to the family, while that person's other events stay busy;
  - a same-titled event is not matched;
  - the mark is kept through re-reads, title changes show on the strip, and a deleted event is removed;
  - the item is handed back with its title and covered removal;
  - "Give it" from the busy/free calendar covers the removal;
  - only the calendar's owner can make it private, which expires open asks;
  - (2026-10-22) the previous owner is told once, only if they have messaged Otie (never a profile or someone who never wrote); a family item on a busy/free calendar is never due an owner colour; an event Otie added for someone stays busy on a busy/free calendar.
- `apps/toolhost/src/portal.test.ts` (`week_make_private`): the calendar's owner makes a family item on a busy/free calendar private, the family sees "busy" again and the open ask is gone; anyone else is refused; a second try says it's already private. `packages/core/src/portal-action.test.ts` covers the signed op.
- `packages/tools/src/week.test.ts` (family items): Mei gives a pickup to Daniel, whose only calendar is busy/free. It moves there and stays in full on Mei's page and in her summary, while his golf stays busy. Daniel then hands it back (refused in live run 3): it moves back to Mei's calendar with no second card on either side.
- `packages/tools/src/week.test.ts`: the refresh with fake apps, the summary, card → yes → answer → calendar move with the covered removal (no second card, recorded once, not reusable for this or another event) → refresh still shows one item "was Maya's"; a handover from the page; "I'll take it" → the owner's "Give it" → the move with no second card (recorded once against the owner's answer, not reusable, not by anyone else), with guests by then (a card), and a parent handing over an event on someone else's calendar (that owner's card); owner colours (Google, Outlook, guests skipped); the colour mapping.
- `apps/web/lib/connections.test.ts`: removing an account deletes Family Week items read under a stand-in label before the address was known, and after a reconnect.
- `packages/tools/src/week.test.ts` (refresh while an account is removed): the removed calendar is skipped and the rest stored. `packages/db/src/week.test.ts` also covers a suppression relabelled with its connection and a store for a gone connection.
- `packages/policy/src/decide.covered.test.ts`, `packages/tools/src/week-policy.test.ts` (cards and policy table).
- The gateway's handover answers (give and take; a "Give it"/short yes for an event on the owner's own calendar records their approval, for one on someone else's it doesn't), the toolhost's `/jobs` refusing turn tokens and `/portal` `week_handover`, the portal's page data, and `apps/web/e2e/week.spec.ts` (needs `TOOLHOST_URL` and `PORTAL_ACTION_KEY` for the handover step).

Revisit if Composio cost per family exceeds the ADR-0019 budget, or if families ask for live pages shared outside the family. Those stay token pages.

## References

- [updates-and-pages research](../research/updates-and-pages.md) §3.9–3.12
- Founder frontend README, "Living pages" and "Access"
- Migrations `0046_live_pages.sql`, `0047_live_pages_security.sql`, `0050`–`0052`, `0062_week_source_connection.sql`, `0063_week_source_connection_security.sql`, `0067_account_removal_security.sql`, `0091_week_family_item.sql`, `0092_week_family_item_security.sql`, `0104_week_private_notice.sql`; `packages/db/src/week.ts`, `packages/db/src/account-data.ts`; `apps/web/lib/connections.ts`; `packages/core/src/week.ts`; `packages/tools/src/week/`; `apps/web/app/p/week/`
