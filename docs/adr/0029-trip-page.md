# ADR-0029: Build the Trip page as the third live page, from booking mail and chat, with no booking or payment

- **Status:** Accepted (Adarsh, 2026-10-22). Built on feat/trip-page (2026-10-21); the six follow-up choices below were approved by Adarsh on 2026-10-22 and built on feat/decisions-oct22 (migration 0105). The product call is Adarsh's: Trip is in the MVP without Book or pay (D4, 2026-10-21).
- **Date:** 2026-10-21
- **Deciders:** Harshith (data model, security); product calls are the founders' (Otie MVP scope, locked 2026-10-16)
- **Notion record:** to be logged
- **Related:** ADR-0007, ADR-0010, ADR-0011, ADR-0021, ADR-0022 (the live pages engine; this is its third page), ADR-0024 (School, the pattern for outside content); [Otie UI integration](../design/otie-ui-integration.md) D4, C1, C2, §4.12

## Context

The locked MVP scope (16 Oct) has three jobs: Family Week, the School page per child, and the Trip page (Part 6 D, flow E3). The approved prototype draws `/p/trip/:id`: a short version, dates and travellers; flights and stay with booked, waiting or not booked and a reference; day by day with one pick each; a budget meter; Book going to Approvals; and per-page sharing toggles. The repo had no trip model at all, so the integration doc parked it as C1 and asked D4. On 21 Oct Adarsh answered: build the Trip page now, without Book or pay.

Two things are out of reach for v1:

- **Booking and payment (C2).** No payment capability exists (`payment` is `never`), `vault_items.may_do` is `{read}` only, and "money is later" in the scope.
- **Per-page sharing (C10).** No page has it: Family Week is family-wide, and School is parents plus that child.

What the trip is built from:

- **Booking mail** is outside content. Today the model reads mail only through `mail_recent` (sender, subject and a 300-character preview), which already taints the turn and is fenced (ADR-0010 as built).
- **The catalogue has a "Trip page from booking mail" automation** (`trip-page`, daily at 20:00, `just_tell_me`). It is on by default in the profile suggestions. Its summary says "Full trip pages the family can open come later".

## Decision drivers

- A forwarded URL grants nothing: membership and visibility are checked in Postgres on every read (ADR-0007, ADR-0022).
- Anything Otie reads from mail is outside content: fenced and counted as taint wherever it comes back (ADR-0010 §4 as built). The model never decides the provenance; code does.
- Nothing books, pays or messages anyone from this page. A Book button that doesn't work is worse than none.
- Reuse what exists: the live pages engine, the mail tools, the automations model.
- No new capability, run kind or service unless it buys real safety.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Stored trips per family (trip, travellers, items) behind `app_private` functions. Filled by two model tools (`trip_save` in chat, after `mail_recent`; the `trip-page` routine, v2, in `do_it` with `note.write`), and read by `trip_summary` and the portal | Same shape as School. Access in SQL. Reuses the mail tool and the automations model. No new run kind | The routine's manifest gains `note.write`, which also covers other `note.write` tools in that run (see Consequences) |
| B. As A, but booking mail goes through a dedicated one-tool run kind (`trip_mail`), like ADR-0024's `school_mail` | Injected mail can reach only the trip tool | A new run kind, a toolhost job, a mail-seen table and a worker sweep: about the size of ADR-0024 for one page |
| C. Keep the routine's WhatsApp summary only, with no page | Nothing new | The scope's third job isn't built |
| D. Build the page with Book through Approvals (`booking.create`) | Matches the prototype | Needs payment, vault `may_do` beyond read and cancellation flows (C2). Out of v1 |

## Decision

Option A. Option B is the upgrade path if evals show injected booking mail reaching `note_save`.

1. **Data** (migrations 0093 schema, 0094 security). Every table is system-only: RLS forced, no policies, no grants.
   - `live_page_kind` gains `trip`. One revision per family, bumped by every change to any of its trips. The new value is used only inside plpgsql bodies, as 0060/0061 did for `school`.
   - `trips`: family, title (1–80), `starts_on` and `ends_on` (dates, local to the trip), a short summary (≤300), an optional budget (`budget_minor` and a 3-letter `currency`), who created it, `created_at` and `changed_at`.
   - `trip_travellers (trip_id, member_id)`: members of the trip's family. Removing a member removes them (cascade).
   - `trip_items`: one row per booking or day item.
     - `kind`: `flight`, `stay` or `transport` (shown under "Flights and stay"), or `activity`, `meal` or `other` (shown under "Day by day").
     - Text: title (1–120) and detail (≤200).
     - Times: `day` with an optional local `at_time` (`HH:MM`), and `end_day` and `end_time` for a stay or a return.
     - Status: `booked`, `planned` (not booked), `free` (nothing to book) or `cancelled`.
     - Booking facts: `reference` (≤40), `price_minor` with `currency`, and `cancel_by` (free cancellation until).
     - Pick: `pick_member_id`, at most one per member per trip ("one pick each"). Set null if the member goes.
     - Source: `source` (`mail` or `chat`), `source_label` and `source_user_id` (cascade with the user).
     - Bookkeeping: `external_id` (unique per trip, so the same booking read twice updates one row), `first_seen_at`, `changed_at` and `removed_at`.
2. **Access** (`app_private`, SECURITY DEFINER, membership from `week_me()`).
   - **Read.** Every member of the trip's family can read it, children included: the prototype's "children see status without Book". A trip of another family, or a made-up id, raises `not_allowed`, the same error, so the page can't tell "not yours" from "doesn't exist".
   - **What's hidden.** A booking `reference` is returned only to parents (admin, co-admin) and to the person whose mail or chat it came from, because a reference plus a surname often opens the booking on the airline's site.
   - **Write.** Parents create and change trips and items, and set anyone's pick. A child may set only their own pick, on a trip they travel on.
   - **No per-page sharing (C10).** The page says "Everyone in your family can open this page." There is no Share toggle.
   - **Retention.** Trips that ended more than 180 days ago are deleted on the family's next trip write.
3. **Sources and provenance.**
   - Code decides the provenance, not the model. An item is `mail` when the call runs in a tainted turn (outside content is in context: `claims.tainted`, sticky per ADR-0010 as built) or in an automation run. Otherwise it is `chat`.
   - The label is code-rendered: "Added by Otie from Maya's mail or chat" or "Maya told Otie in chat" (Adarsh, 2026-10-22). Code files an item as mail whenever the turn had read outside content, so a "mail" item may be something typed in chat just after; the label says so. Migration 0105 rewrites the earlier "From Maya's booking mail" labels.
   - A card number must never reach a page children read. Since 2026-10-22 (Adarsh) a 13–19-digit run passing the Luhn check is hidden in the saved text ("•••• 4242", the last four kept) in every text field (trip title and summary; item title, detail and reference), instead of refusing the whole save (`hideCardNumbers`, @rift/core). Most 13-digit e-ticket numbers fail the check and are kept as they are; the about 1 in 10 that pass lose all but their last four digits. It is done in the tool's run, not as a zod transform, so the input schema still converts to JSON Schema.
   - **Mail goes through the existing tools.** In chat the model reads booking mail with `mail_recent` (which taints the turn and is fenced) and files it with `trip_save`. The `trip-page` routine does the same each evening.
4. **Tools** (`packages/tools/src/tools/trip.ts`; private chats only).
   - `trip_summary`. Capability `memory.read`, so routines with `memory.read` in their manifest may call it. It declares untrusted output, so every result is fenced and taints the turn: titles may come from mail, or from other family members' words. It lists the family's trips, or shows one with travellers, bookings, days, picks, budget and the page link. It never offers to book.
   - `trip_save`. Capability `note.write`: internal, auto, no new capability. It creates a trip or updates one (by id or title):
     - dates, summary, budget and travellers by first name;
     - bookings and day items, upserted by a stable key (kind and reference, or kind, day and title);
     - picks;
     - removing items or the whole trip, in interactive turns only, so an automation run never deletes.
   - Nothing sends, books or changes a commitment, so nothing needs a card (ADR-0010 §1).
5. **The automation.** `trip-page` moves to version 2: `do_it`, manifest `mail.read`, `calendar.read`, `memory.read`, `note.write`, `message.self`. Its instructions file each new booking with `trip_save` and report the trip in one or two lines with the page link.
   - **Existing routines aren't changed.** Their stored mode and manifest are consent the person gave. A v1 routine (`just_tell_me`, no `note.write`) still runs, but its `trip_save` call is set aside as needs-OK (`just_tell_me_reads_only`), so it reports the trip as before and lists the save as something to approve. People re-add the automation to get the page filled automatically.
6. **Page.** `/p/trip/[id]`, where `id` is a UUID only, on the portal shell.
   - **Headers.** It gets the same treatment as `/p/week` and `/p/school/:child`: the portal's CSP and headers plus `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`. The proxy matches exactly `/p/trip/:id`. After sign-in, `?next=trip-<uuid>` returns to it. The metadata title is "Trip" and names no one.
   - **Content.** Flights and stay, Day by day, Budget (a native `<meter>`, booked prices in the budget's currency) and One pick each. An item opens a drawer through `?item=<id>`.
   - **No Book button.** A parent sees, once: "Otie doesn't book or pay yet. Book it yourself, then forward the confirmation email to Otie and it shows up here."
   - **Statuses.** "Booked", "Not booked yet", "No booking needed", "Cancelled". There is no "Waiting for your yes", because nothing waits.
   - **Access.** Signed out goes to sign-in and back. Anyone else, or a made-up id, sees "This page is private to its family."

## Decided on 2026-10-22 (Adarsh)

Adarsh accepted this ADR and its six open choices on 2026-10-22:

1. **The routine's wider `note.write` is accepted** (see Consequences). It only writes things the family can see and fix.
2. **Old v1 routines are left as they are.** Their mode and manifest are the person's consent; their saves stay set aside as needs-OK, and re-adding the automation gives v2 (§5).
3. **Removing a mailbox, or its owner leaving, deletes the trip items that came from it** (Consequences; migration 0105).
4. **Label wording:** "Added by Otie from X's mail or chat" (§3).
5. **"Booked" is the model's call in v1.** Only the tool's instructions ("booked only if a confirmation says so") stop it marking something booked; no code checks it. The page says Otie doesn't book.
6. **Card guard:** hide the card number in the saved text instead of refusing the save (§3).

Website choices recorded the same day: undated trips count as upcoming, and every trip that isn't over is listed, with no cap (`upcomingTrips`, nav and Home; `apps/web/lib/trip.test.ts`).

## Consequences

- Positive:
  - The third MVP job exists, on the same engine and rules as the other two.
  - Access lives in SQL, and a forwarded link grants nothing.
  - Mail-derived text is fenced everywhere it returns to a model.
  - No new capability, run kind or service.
  - The existing automation now fills the page it promised.
- Negative / accepted risks:
  - **The routine's manifest gets wider.** Manifests key on capability, not tool, so `note.write` in the `trip-page` routine also lets that run call `note_save` and `school_file_items`. (`school_file_items` refuses non-interactive runs, so in practice that leaves `note_save`.) Injected booking mail could at worst save a note or file wrong trip items, all internal and visible, and never send. Option B removes this if evals show it matters.
  - **Mail-derived items aren't tied to a connection, so removing any mailbox removes all of them** (Adarsh, 2026-10-22). They came through `mail_recent` in a turn, which may span several mailboxes, so Otie can't tell which mailbox an item came from. Removing any of a person's mailboxes (flow E7) deletes every trip item filed from their mail (`trip_forget_mail`, called by `removeConnection`), and the Connections remove screen counts them (`trip_mail_item_count`). This errs on the side of deleting. Leaving the family, or being removed, deletes them too (`end_household_membership`, as for School). Items they told Otie in a plain chat turn stay the family's. They also go with the person's account (cascade on `source_user_id`) and with the trip.
  - `mail_recent` gives only a 300-character preview, so references and prices often come from what the person says in chat, not the mail.
  - Old `trip-page` routines need re-adding to fill the page (above).
  - **Migration numbering.** 0093–0094 follow launch's 0092. A branch merged first that adds the same numbers means renumbering the journal and snapshots.
- Follow-ups:
  - ~~Wiring for other packages: a nav entry per upcoming trip (S3) and Home's Trip tile (H5).~~ Done on `feat/otie-ui-wiring` (2026-10-22): the shell lists one "<title> trip" entry per trip that isn't over yet by the viewer's own date, undated trips included (`upcomingTrips`, `tripList`), with the `trip:<id>` key the page now passes; Home shows a tile per such trip from `loadTripPage(...).view`: dates, the budget meter (when there is a budget) and a status line (`tripTileStatus`: "Everything's booked", "Stay not booked yet", "N of M bookings booked", "No bookings yet"). No trip, no tile.
  - Book and pay (C2), per-page sharing (C10), and Option B if evals call for it.
  - ~~Whether trip items read from a leaving member's mail go with them (ADR-0021).~~ Yes (Adarsh, 2026-10-22; see Consequences).

## Validation

- `packages/db/src/trip.test.ts`:
  - (2026-10-22) removing a mailbox deletes only that person's mail items, counts them, bumps the page, and removal from the family deletes them too;
  - access: family members read, others get `not_allowed`, a made-up id gets the same;
  - references only for parents and the source person;
  - writes: parents only, and a child sets only their own pick;
  - one pick per member, the upsert by key, removal, retention and the revision bump.
- `packages/db/src/rls.test.ts`: `rift_app` can't read the tables directly.
- `packages/tools/src/trip.test.ts`:
  - create and update in chat (`chat` label);
  - a tainted turn files as `mail`;
  - an automation run with the v2 manifest is allowed, and with the v1 manifest the save is set aside;
  - card numbers are hidden in what is saved, in every field (2026-10-22); a child's pick works, the summary is fenced, and group turns are refused.
- `packages/tools/src/turn-taint.test.ts`: `trip_summary` taints the turn.
- `apps/web/lib/live-routes.test.ts`: the route's headers, proxy matcher and return page, and that `/p/<token>` keeps its own headers. `apps/web/lib/trip.test.ts`: the page data per viewer, and private for another family, a made-up id and a malformed one.
- `apps/web/e2e/visual.spec.ts`: the route at three widths under the production CSP.

Revisit if families ask to share a trip outside the family (a token page, ADR-0022), or when money arrives (C2).

## References

- Otie MVP scope (locked 2026-10-16): Part 6 D, flow E3; prototype `docs/design/otie-ui-prototype/portal-pages.js` (`PAGES.trip`, `COMP.trip`)
- Migrations `0093_trip_page.sql`, `0094_trip_page_security.sql`, `0105_trip_mail_items.sql`; `packages/db/src/trip.ts`; `packages/core/src/trip.ts`; `packages/tools/src/tools/trip.ts`; `packages/templates/src/catalog.ts` (`trip-page` v2); `apps/web/app/p/trip/[id]/`; `apps/web/lib/trip.ts`
