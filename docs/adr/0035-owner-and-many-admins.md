# ADR-0035: Let a family have any number of co-admins, adults and children, with one owner

- **Status:** Accepted (Shaurya, 2026-11-04, on WhatsApp). Built in stacked PRs into `launch` (below)
- **Date:** 2026-11-04
- **Deciders:** Adarsh (data model, security; the risk-lane reviewer, docs/engineering/workflow.md); product: Shaurya
- **Notion record:** to be logged
- **Related:** amends ADR-0021 (roles and invites); touches ADR-0005, 0024, 0025, 0029, 0030, 0033, 0034

## Context

- ADR-0021 allows one admin, **at most one co-admin**, and any number of children (partial unique index `household_members_one_co_admin_uq`; `create_household_invite` lets only the admin invite the co-admin, and only while there is none; `redeem_household_invite` refuses `role_taken`).
- So a family can hold only two adults with full access. Everyone else must join as a child.
- Shaurya, 2026-10-31: "allow ppl to pick as many of each type of persona - so some families can have multiple co admins, some families will have multiple children, some families will have just adults".
- Shaurya, 2026-11-04: he can't test in his own family ("only 4 people allowed"). The code has no limit of exactly 4; the limit he hits is the two-adult one.
- "Co-admin" is also the **parent privacy tier**. `role in ('admin','co_admin')` is the check behind:
  - each child's own-WhatsApp chats (ADR-0030);
  - vault logins shared with parents (ADR-0025);
  - trip booking references (ADR-0029);
  - every child's School page (ADR-0024);
  - booking runs (ADR-0033);
  - plan sharing (ADR-0005);
  - who handles what and the family's tasks (ADR-0034).

  Allowing many co-admins gives that view to every co-admin. In an adults-only family (parents and grown children), every adult would then see the others' vault logins and booking references.

## Decision drivers

1. Families of any shape: several co-admins, several children, adults only.
2. Privacy: a grown-up who doesn't run the family must not get the parent view of other people's things.
3. Smallest blast radius. About 50 SQL functions compare roles to the literals `'admin'` and `'co_admin'`, so renaming an enum value would break them at run time.
4. The rule lives in the database (ADR-0007), as now.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Drop the one-co-admin limit only | Tiny change; every parent check stays correct | Every extra adult becomes a parent: sees children's chats, shared vault logins and booking references. Wrong for adults-only families |
| B. A drops the limit **and** adds an `adult` role: their own chat, mail, calendar and Family Week, with no parent view of others and no family management | Fits all three shapes; privacy holds; parent checks unchanged; one new enum value | A new role touches the invite flow, onboarding steps and each "is a parent" check (each must decide whether `adult` is in or out) |
| C. Per-person permission lists | Most flexible | Big redesign of every check; ADR-0021 §7 deferred it; too much before launch |

## Decision

Option B, with Shaurya's answers of 2026-11-04.

1. **Roles.**

   | Role | How many | Shown as |
   |---|---|---|
   | `admin` | one | **Owner** |
   | `co_admin` | any number | **Co-admin** (a parent) |
   | `adult` (new) | any number | **Adult** |
   | `child` | any number | **Child** |
   | `child_profile` | any number | **Child (no phone)** |

   - The database keeps the value `admin`; the portal and chat say "owner" (driver 3).
   - Every "parents only" check already lists `('admin', 'co_admin')`, so adults are outside all of them without touching those functions. Two checks were written the other way round ("not a child"): `member_summary_default` (adults get the daily summary on, which is right) and `vault_store_item` (it is about whom a login is *for*; the caller must already be a parent through `vault_parent`). Both stay.
2. **Limits.**
   - `household_members_one_co_admin_uq` is dropped; one owner stays (`household_members_one_admin_uq`).
   - **Family cap: 12 people with an account** (Shaurya: "cool, lets have it"), in `app_private.family_max_accounts()`. One box serves them all (ADR-0026) and the cost model plans 2–2.5 per family. Child profiles don't count. `create_household_invite` counts members with an account plus open invites; `redeem_household_invite` counts members. Past it: `family_full`.
3. **Who may do what.**
   - Owner and co-admins are the parents and keep every parent check.
   - **Invites:** any parent invites a co-admin, an adult or a child, and revokes, resends or renews any invite. `role_taken` and `co_admin_exists` are gone.
   - **Changing a role** (`set_member_role(member, role)`; Shaurya: "existing admin and owner can promote anyone like how whatsapp or discord does", and a co-admin may demote another co-admin, "say mom/father demote any child who was marked as admin"):
     - any parent moves anyone with an account between co-admin, adult and child, the WhatsApp way;
     - never the owner (`not_allowed`); any role to any other in one step, a child straight to co-admin included (amended 2026-11-07, Adarsh: "make it simple"; migration 0118 dropped `adult_first`); a child profile has no account (`bad_member`);
     - stepping down from parent ends what only parents have, in the same transaction: plan sharing (whoever relied on the plan is told) and every WhatsApp they linked (ADR-0030, end reason `role_changed`);
     - a child who stops being a child: their phone's links end (`role_changed`) and the study-buddy style is cleared;
     - someone becoming a child loses any duty in "who handles what";
     - the person is told in their own chat; audit `family.role_changed`.
   - **Removing:** any parent removes anyone but the owner and themself, co-admins included.
   - **Ownership:** only the owner hands it to a co-admin (`hand_over_family`), and stays on as a co-admin (audit `family.admin_handed_over` with `stays`). When the owner leaves, they name the co-admin who becomes owner; `leave_family_preview` lists every co-admin (`co_admins`) and names the first; the confirm screen says to hand over on Family and access first to pick another. No co-admin but others: `remove_members_first` (make someone a co-admin first).
   - **Adults** get their own chat, AI plan, mailboxes and calendars, Family Week, tasks for them or added by them, and their own private tasks. They may be put in charge of any area in "who handles what" (Shaurya: "cool"; `family_duty_set` and `mail_alert_file` accept `adult`). No parent view: no children's School pages or WhatsApp, no Vault (it is parents-only: `vault_parent` guards every Vault function, so an adult can't keep even their own logins there for now), no booking references but their own, no booking runs, no plan sharing, no family management, no setting who handles what. On Family Week they ask and answer handovers like any member without parent rights: their own items, and items of people with a chat, never a child profile's (`week_ask_handover`). In the portal they get the grown-up chat styles (study buddy is for children). Reading their own WhatsApp groups (ADR-0030) stays parents-only for now.
4. **Sign-up.** An adult goes through the co-admin's steps (WhatsApp, accounts, AI plan, what Otie learned, personality, sharing); only parents are offered to share their plan.
5. **Copy.** "Admin" becomes "Owner" on screen and in Otie's messages; "both parents" becomes "every parent"; the join page and invite forms offer Adult.
6. **Not now:** per-person permission lists (option C); more than one owner; adults reading their own WhatsApp groups; offering adults as handover suggestions (`freeMembers` suggests parents only).

## Build (stacked PRs into `launch`, risk lane)

Each PR is under 500 changed lines and keeps `pnpm check` green; each replaced SQL function is its latest body with only the role lines changed.

1. This ADR.
2. **Database: invites and the cap.** `adult` in `app.member_role`, the one-co-admin index dropped, `household_invites_role` compared as text (the new value can't be used in the migration's own transaction), `own_wa_links_end_reason` gains `role_changed`; `family_max_accounts`, `create_household_invite`, `redeem_household_invite` (`family_full` replaces `role_taken`), `replace_household_invite` (a resend or renewal of an expired or revoked invite needs room under the cap; Flow E6's answer says when the family is full), `remove_household_member`. Portal and tools types accept `adult`. The portal's two-way role fallbacks get an `adult` branch: `stepsFor` sends an adult through the co-admin's sign-up steps (`apps/web/lib/steps.ts`), an open adult invite shows as Adult (`apps/web/lib/family.ts`), and the Vault page tells an adult that only the parents keep logins there (`apps/web/lib/vault.ts`, `kind: "adult"`).
3. **Database: leaving and the owner.** `leave_my_family` (names the co-admin), `leave_family_preview` (+`co_admins`), `hand_over_family`; revoke, resend, ask and answer renewal for any parent, a co-admin's invite included (until this lands, a co-admin's invite is the owner's to manage, as before); "owner" in Otie's messages and the leave screen.
4. **Database: role changes and duties.** `set_member_role`; `family_duty_set` and `mail_alert_file` accept adults; the `family_duty_set` tool.
5. **Portal.** Invite drawer and sign-up step (Child with a phone, Adult, Co-admin), role changes and "Make owner" on each member's drawer, the join page, copy ("owner", "every parent"), a browser test (`e2e/family-roles.spec.ts`) and responsive cases; docs (`packages/db/README.md`, ADR-0021, ADR-0034, glossary).

## Validation

- Shaurya's family (more than two adults) joins on staging, and each person sees only what their role allows.
- An adult gets `not_allowed` from every parent-only function, as the tests show.
- Revisit if families ask for per-person permissions (option C), or hit the cap of 12.

## References

- Shaurya on WhatsApp, 2026-10-31 and 2026-11-04 (roles; answers to the four questions).
- ADR-0021, ADR-0030 (own WhatsApp end reasons), ADR-0034 (who handles what).
