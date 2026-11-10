# ADR-0021: Model a family as roles on household members, with single-use invite tokens redeemed in the database

- **Status:** Accepted (Adarsh, 2026-10-18). Records the founder's locked scope (16 Oct) and Adarsh's decisions on roles, invites and plan sharing (ADR-0005). **Amended by ADR-0035 (2026-11-04):** one owner (still `admin` in the database), any number of co-admins, a new `adult` role, role changes by any parent, a hand-over at any time, and a cap of 12 people with an account; the one-co-admin rules below (`role_taken`, `co_admin_exists`, "the co-admin is the admin's to remove") no longer hold
- **Date:** 2026-10-17
- **Deciders:** Harshith (data model, security); product calls are the founders' (Otie MVP scope, locked 2026-10-16)
- **Notion record:** to be logged (roles, invites, child profiles; the provider-terms risk of a child using a parent's plan, ADR-0005)
- **Related:** ADR-0005 (plan scope), ADR-0007 (RLS), ADR-0011, ADR-0015, ADR-0019; Otie MVP scope Part 3 (Flows A–D, E6), Part 5, Part 6 A–C

## Context

Otie (formerly Rift) serves a whole family on one WhatsApp number: every member has their own chat, children included, and a young child without a phone is a profile the parents manage (MVP scope Part 5 §2). Until now a household was a set of `adult` members, created on demand by `ensure_my_household`, with no way to bring anyone in. The founder's frontend demo shows the screens but says plainly that its access logic is not security: the backend must provide "a random single-use token, intended role/member, expiry, revocation, transactional redemption … bound to verified identity; reject reuse and conflicting household membership". Every page and the worker need to know who is a parent and who is a child.

## Decision drivers

- Authorisation in the database (forced RLS + narrow `SECURITY DEFINER` functions, ADR-0007), never in the portal or the browser.
- One admin, at most one co-admin, any number of children; one family per person.
- Invite links must be safe to forward and to paste in chats: single use, short-lived, revocable, and useless once replaced.
- Child profiles must exist without an account (no sign-in, no chat, no address).
- Small, testable SQL; no new service.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Roles on `household_members` with its own id; nullable `user_id` for child profiles; `household_invites` table; all changes through `app_private` functions | One table for everyone on Family Week; constraints (partial unique indexes) enforce the rules; RLS reads stay simple | Changing the primary key of an existing table; a migration with a data backfill |
| B. A `users` row (no identities) for each child profile | No nullable `user_id` | Fake accounts that can't sign in, export or delete themselves; leaks into every per-user table and job |
| C. Reuse the DEC-1 `invites` table | No new table | Different purpose (closed-beta allowlist), no family or role; its functions and tests would change meaning |

## Decision

Option A.

1. **Members.** `household_members` gets an `id` (UUIDv7) primary key and these columns: `role` (`member_role`: `admin`, `co_admin`, `child`, `child_profile`), `display_name` (child profiles only), `colour` (`member_colour`, 8 colours), `style` (`chat_style`: `direct`, `warm`, `playful`, `study_buddy`), `age`, `school_level` and `daily_summary`.
   - Constraints:
     - one admin per family, at most one co-admin (partial unique indexes);
     - colours are unique within a family;
     - `user_id` is unique, so a person belongs to one family;
     - `user_id` is null exactly for `child_profile`;
     - the study buddy style is for children only.
   - Members of a family can read its rows (RLS).
   - A member may update only their own `colour`, `style` and `daily_summary` (column grants plus an RLS policy).
   - As built 2026-10-18 (migration 0050): the daily summary is on by default for the admin and co-admin and off for children and child profiles (a trigger on insert and when a row becomes a child's; a child can turn it on in Settings). Existing children were switched off once; an earlier explicit "on" couldn't be told apart from the old default.
   - Everything else changes through functions:
     - `save_child_profile` and `remove_household_member`: admin or co-admin; nobody removes themself or the admin; the co-admin is the admin's to remove;
     - `set_household_name`;
     - `my_family()`: the member list with names, for members only.
2. **Who creates a family.** Only the parent who starts one does, at their first Google or Microsoft sign-in without an invite (`ensure_my_household`, now creating the admin; the box manager calls it too). People who arrive through an invite are members before anything calls it.
3. **Invites** (`household_invites`):
   - a 256-bit random token in the link, stored only as SHA-256;
   - bound to the family, the role (`co_admin` or `child`), the invitee's name and, optionally, a child profile to take over;
   - `expires_at` 7 days, `revoked_at`, `used_at`/`used_by`, and `replaced_by` (resend);
   - admins and co-admins of the family can read their invites; nobody else.

   The functions:
   - `create_household_invite`: admin or co-admin. Only the admin invites the co-admin, and only while there is none.
   - `household_invite_preview`: what the join page shows to anyone holding the token, namely family name, inviter, invitee, role, status (`valid`/`expired`/`revoked`/`used`) and member names. An unknown token returns nothing.
   - `redeem_household_invite`: runs as the signed-in person, in one transaction with the invite row locked. It refuses `used`, `revoked`, `expired`, `role_taken` and `in_other_family`, the last when the person is in a family with anyone else in it or with open invites. Someone alone in a family of their own (they began sign-up before the invite came) leaves it, and their plans stop being shared there. It attaches the person to the child profile when the invite names one.
   - `revoke_household_invite`, `resend_household_invite` / `replace_household_invite`: a new token, the old invite revoked and pointing at its replacement.
4. **An expired invite (Flow E6).**
   - `ask_invite_renewal`: the expired page's "Ask for a new invitation". It queues one WhatsApp message to the inviter (or the admin) in their own chat, once per invite: "Arjun tried an invite that expired. Send a new link?", with "Send new link" and "Not now". The reply-first gate still decides delivery.
   - `answer_invite_renewal` is the gateway's handler for the parent's answer. It is limited to the latest open request within 7 days in a family they run, and makes the new link.
   - The portal rate-limits asks per IP.
5. **Plan sharing** (ADR-0005, 2026-10-17): a trigger on `ai_plans` refuses `shared_with_household` unless the owner is the admin or co-admin of that family. A migration unshares any existing plan that breaks the rule. Turns use your own plan first, else one shared by a parent (`box_for_turn`, unchanged).
6. **Leaving, and removal** (as built 2026-10-18; migrations `0064_leave_family.sql`, `0065_leave_family_security.sql`). One core, `end_household_membership`, serves both `leave_my_family` (the member, from Settings → Leave the family) and `remove_household_member` (a parent, on Family and access), so cleanup is identical:
   - every AI plan of the person stops being shared, leaves the family and needs signing in again (`signed_out`); people who relied on it need to connect their own (the leave confirm screen counts them; the remove confirm screen, from `removal_plan_effects`, says how many lose Otie's AI and whether you do);
   - their calendars stop feeding Family Week (their items, sources, suppressions and views there are deleted; their connections stay theirs); items they owned on other members' calendars go back to that calendar's owner;
   - their mail stops feeding the School page (ADR-0024): school items read from their mailbox, and the mail seen, are deleted; items they filed from chat and calendar links stay the family's (the leave confirm screen counts them, `my_school_items`). Their `school_mail_seen` rows go with the items: launch keeps those rows on a mailbox removal only so that later removal can find the items, and here the items are deleted in the same step;
   - trip items filed from their mail leave the family's trips (ADR-0029; Adarsh, 2026-10-22, migration `0105_trip_mail_items.sql`); items they told Otie in a plain chat turn stay;
   - their portal sessions end, so their next sign-in starts a family of their own;
   - their daily summary (the family's) pauses; the summary sync turns it back on from their next family's setting;
   - their sign-in in the household box is queued in `box_account_removals` in the same transaction; the box manager removes it (`POST /accounts/remove`, ADR-0016), at once if the box is running, else on its next start. Someone back in the family before then is dropped from the queue.
   - Who may leave: a co-admin or a child, always. The admin hands the admin role to the co-admin in the same call (the confirm screen names them; a stale screen gets `needs_new_admin`). An admin alone with child profiles closes the family: child profiles deleted, open invites revoked, `households.closed_at` set (the household row stays; its box is deleted, below). An admin with others and no co-admin can't leave yet (`remove_members_first`). `leave_family_preview` gives the confirm screen exactly what will happen.
   - A closed family is inert (`0068_leave_followups.sql`). Closing ends every membership, so member-driven paths (DM and group turns run as the sender through their membership, routines, summaries) already find nothing; `app_private.household_open` also gates what is keyed on the household: `box_for_turn` (every turn's box), `week_due_refreshes`, `school_due_refreshes`, `week_colours_due`, `week_due_handover_syncs` and `boxes_stale` (no wake-ups). `boxes_with_removals` is not gated: removing a sign-in from a box already running isn't a wake-up.
   - Closing deletes the family's box (as built 2026-10-18, `0071_close_destroys_box.sql`, `0072_close_destroys_box_security.sql`), so the closer's sign-in doesn't sit on a stopped disk until the substrate drops it. The close queues it in the same transaction (`boxes.destroy_requested_at`). The box manager's sweep (`box-sweep`, every minute, a DBOS scheduled workflow) deletes it through `BoxProvider.destroy` (Boat's sandbox delete; the local provider stops the process and removes its folder) without ever starting it: a stopped box at once; a running one only when its agent says nothing runs in it (a busy or silent box waits; the idle stop takes it down and the next sweep deletes it), after its waiting sign-in removals. A failed delete is retried with backoff (1, 2, 4 … minutes, at most hourly, indefinitely); `boxes.destroy_attempts` and `destroy_error` (a code such as `BoxUnavailable:capacity:503`, never a URL) record it, and the manager logs a `box_destroy_failed` line. Done: `box_destroyed` marks the row `destroyed`, clears its endpoint and workspace root (the row stays for the start history; its sealed token opens nothing once the sandbox is gone), closes its sign-in removals and writes the audit event `box.destroyed`. Nothing brings it back: `box_for_turn` and `boxes_stale` are gated on the closed family, `box_ensure_mine` refuses one, `box_save` records nothing on a row being destroyed but a stop, and the manager re-reads the row before any create or start (`BoxUnavailable` `closed`). The family's portal reads (ADR-0025) end in the same step: queued, running or waiting reads are failed `closed`, a running runner sees its lease refused within 30 s and destroys its browser VM, and a VM whose task row went with a deleted child profile is kept in `browser_vm_leftovers` for the worker's lost-task sweep (`browser_tasks_lost`) to destroy if no runner did.
   - Notices: the leaver (or removed person), the admin when someone else leaves or the co-admin removes someone, a new admin and, on a handover, everyone else in the family with an account (migration `0068_leave_followups.sql`), and (from the shared core) every member with an account who relied on the leaver's shared plan (no connected plan of their own, no other parent's plan shared; `plan_relying_users`), including a parent who removed the person whose plan they used, are each told in their own WhatsApp chat, once per change, through the outbox. Nobody without a private chat with Otie is messaged, and the gateway's reply-first gate (ADR-0002, ADR-0015) still decides delivery. Audit events `family.left`, `family.admin_handed_over`, `family.closed`.
6a. **Duplicate-child warning** (Adarsh, 2026-10-22; from live run 3, where Mei invited a new "Aarav" while the profile "Aarav Lim" existed and he got two School pages). Inviting a new child, or adding a profile, whose first name matches a child, a profile or an open child invite in the family is answered once with a warning (`sameChild`, `apps/web/lib/family-rules.ts`). The parent can confirm and go ahead, because two children may share a name. To give an existing profile its own chat, the profile's "has a phone now" invite turns that member into the chat member, so the School page stays one. A warning in the portal only: the database doesn't refuse it.
6b. **Child profile ages** (2026-10-22, prototype default, for Adarsh to confirm): the portal takes 0 to 12 for a child profile, as the prototype does; the database check stays 0 to 30, so profiles saved earlier keep their age until edited. An invite has no age yet (the prototype's 6 to 17 is not built).
7. **Not now:** deleting a family's data in Postgres on close (its box and the files in it are deleted, above), per-page access lists (live pages: ADR-0022; Family Week is for the whole family), moving the admin role other than when the admin leaves.

## Consequences

- Positive: every rule the demo only drew is enforced by Postgres and covered by tests in `packages/db/src/family.test.ts`: roles, colours, one family per person, invite reuse, expiry, revocation, resend, conflicts, RLS, plan sharing, and E6. The portal holds no authorisation logic.
- Positive: a child profile can become a member with a phone later (an invite that names the profile).
- Negative: a tokenised link can be forwarded. It works for whoever signs in first with it, once, within 7 days; parents can revoke it. Binding invites to an address isn't possible, because a child may sign in with any Google or Microsoft account.
- Negative: leaving, or being removed, leaves the person's account without a family; their next sign-in starts a new family of their own, and their AI plan needs signing in again there.
- Negative: a closed family's household row and box remain until removed by hand (runbook, ADR-0016).
- The family name and the inviter's first name are visible to anyone holding a valid link (by design: the join page).

## References

- Otie MVP scope (locked 2026-10-16), Parts 3, 5, 6; founder frontend README "Wire these boundaries first"
- Migrations `0042_otie_family.sql`, `0043_otie_family_security.sql`, `0064_leave_family.sql`, `0065_leave_family_security.sql`; `packages/db/src/family.ts`; `apps/web/lib/family.ts`, `apps/web/lib/leave-copy.ts`, `apps/web/app/settings/leave/`
