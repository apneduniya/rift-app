# Otie portal: screen map

Every route in `portal.html`, tied to the locked scope: **Part 6 C (portal pages) and D (live pages)** of `docs/product/2026-10-16-otie-mvp-scope/otie-mvp-scope.html`, and the everyday flows **E1 to E7**. The UI cleanup changes the look, not the agreed functions. Family Week, School and Trip are the three jobs. Money is later, so there is no Money page.

Open any route at `http://localhost:4321/portal.html#<route>`. States are switched with the **Prototype** pill (bottom right) or by doing the journey.

| Route | Scope | What it does | States you can see |
|---|---|---|---|
| `#/home` | 6C Home | Today's items for this person, tomorrow, links to the live pages, waiting approvals with Yes/No, handover asks for this person, what Otie did with Undo for 24 hours | normal, loading, quiet day; Maya, Arjun and Aarav each see their own |
| `#/approvals`, `#/approvals/:id` | 6C Approvals, E3 | Every send, accept, book and pay: recipient and exact text, or merchant, amount, card and cancellation terms. Yes/No, history tab, Undo after No | waiting, doing, done, said no, failed (nothing charged), nothing waiting |
| `#/family`, `/family/:member`, `/family/invite`, `/family/add` | 6C Family and access, E6 | Members with role, age and unique colour; colour change (taken colours locked); child profiles add and edit; invite with copy link, WhatsApp, resend, revoke; remove with undo; who can open each page | normal, invite waiting, invite expired |
| `#/connections`, `/connections/groups` | 6C Connections, E4, E7 | Google and Microsoft accounts with status, reconnect, remove (deletes what Otie read) and what the family sees; Otie number; own WhatsApp with the chats Otie may read and unlink; AI plan status and use left; family plans (parents). No model or reasoning picker | checking, connected, needs sign-in, disconnected, plan near its limit, plan needs reconnect |
| `#/vault`, `/vault/add`, `/vault/:id`, `/vault/:id/edit` | 6C Vault | School and booking logins and payment references: who may use each, read, book or pay, activity log, pause all, add, edit, remove. Demo secrets only | normal, empty, paused |
| `#/vault/check/:id` | 6C Login check, E1 | Parent hand-off for a Singpass check: open, approved, reading, done; then the School page refreshes | waiting, approved, done, expired, didn't work, waiting for another parent |
| `#/automations`, `/automations/add`, `/automations/:id` | 6C Automations | Jobs on the person's own AI plan: on/off, schedule, last result with a fix link; add from suggestions, edit, remove with undo | normal, none yet, a run failed |
| `#/settings` | 6C Settings | How Otie talks (Otie changes outfit, as in onboarding), own unique colour, summary time, quiet hours, AI plan, backup email, leave the family, delete account | normal; leave and delete confirmations lead to their own pages |
| `#/p/week`, `/p/week/:item` | 6D Family Week, E2 | Seven-day grid by owner colour (day view on phones), clashes and pickup gaps, item source, "Otie added", changed since you last looked, ask someone to take an item, take it, "was Maya's" note | normal, loading, empty week, a calendar failed |
| `#/p/school/:child` | 6D School page, E5, E1 | Child switch for parents; due, late, done, tests, grades, forms, announcements; source and last read per item; refresh; login-check banner with stale data; the child's own view | normal (SLS waiting for a check), refreshed after the check, loading, portal error, nothing due |
| `#/p/trip/:id` | 6D Trip page, E3 | Short version, dates, travellers, flights and stay, day by day, one pick each, budget, Book goes to Approvals, booked or planned, shared with chosen members | normal, loading, all booked; children see status without Book buttons |
| `#/signin` and gates | 6D No access | Not signed in: sign in. Signed in but not in the family: private page. Child on a parents' page. Page not shared. Left the family. Account being deleted. Unknown link | via "Viewing as" in the Prototype pill |

## Journeys that cross pages
1. **Home → Approvals → Trip booked.** Yes on the Penang hotel (Home or Approvals) books it, adds it to history and to What Otie did (Undo cancels it), and the Trip page shows it booked with the reference. Book on the funicular in the Trip page creates the approval and opens it.
2. **Family Week handover.** Open Ethan's swim, ask Arjun. Answer as Arjun (Home shows the ask), take it: the item turns Arjun's colour, shows "was Maya's", and Maya sees the change in the strip.
3. **School login check.** The School page shows Monday's SLS work and a banner. Do the check, open Singpass (simulated), and the School page comes back refreshed with new items.
4. **Personality and colour.** Pick Warm in Settings: Otie changes outfit and voice on every page. Pick Coral: everything Maya owns turns coral everywhere.

## Simulated, not live
Everything. Made-up family data in `portal-data.js`, kept in this browser's localStorage (Reset demo in the Prototype pill). No messages, bookings, payments, sign-ins or account changes leave the page. Buttons that would open another service (WhatsApp, Google or Microsoft sign-in, Singpass, Parents Gateway, OpenAI or Anthropic sign-in) say so and offer a demo step instead.
