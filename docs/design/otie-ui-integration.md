# Otie UI integration: mapping, constraints and foundation plan

Status: **Draft for review** (Adarsh, Shaurya) · 2026-10-20 · Phase 1 (docs only, no pages ported)

- **Source.** Shaurya's approved clickable prototype, pinned at `1c8a311` and copied read-only to [`otie-ui-prototype/`](otie-ui-prototype/). Its route table is [`screen-map.md`](otie-ui-prototype/screen-map.md).
- **Target.** `apps/web` (Next.js 16.4, App Router, Cache Components, Tailwind v4) as built on `launch` at `bef5404`.
- **Not verifiable here.** screen-map.md cites `docs/product/2026-10-16-otie-mvp-scope` (Part 6 C and D, flows E1 to E7), but that file isn't in this repo. Scope references below are taken from screen-map.md as written.

How to read this:

- §1 lists the decisions we need first.
- §2 sets the hard constraints.
- §3 maps the prototype's hash routes onto our paths.
- §4 goes route by route and state by state.
- §5 is the register of things with no backend.
- §6 lists copy that promises behaviour we don't have.
- §7 covers our pages the prototype doesn't draw.
- §8 is the foundation plan; §9 has the work packages.

## Buckets and how they are counted

| Bucket | Meaning |
|---|---|
| **a** | **Restyle an existing page or state.** Same data and actions, new look and copy. |
| **b** | **New UI over a backend we already have.** The tables and write paths exist, and the DB functions and actions are named. At most it needs a thin read function, a query parameter or a portal-action op. No new table, no ADR. |
| **c** | **Shown in the prototype with no backend.** It needs a data model, a workflow, an ADR or a product decision. §5 says which. |

**Unit of count:** one row in the §4 tables. A row is one route, one state, one drawer, or one journey step. Some prototype features are half built, and those are split into two rows (for example "Undo, calendar" is a and "Undo, anything else" is c). Totals are in §4.16.

---

## 1. Decisions needed first

These block the foundation branch, or change what several packages build. The owner is in brackets.

| # | Decision | Why it matters | Options |
|---|---|---|---|
| D1 | **Brand tokens** (Adarsh) | The prototype is a warm-grey canvas `#F1F0EC` with near-black ink `#1C1917`, a sky accent `#38B6F0`/`#0E7DB8`, black buttons and white cards. Accepted **ADR-0011** records the Otie rebrand as Espresso, Cinnamon, Cream, Sage, Paper and Coral (`globals.css`, heyotie.com/brand). An Accepted ADR wins over code and docs. | **Settled 20 Oct**, see §1.1 |
| D2 | **Fonts and licence** (Adarsh) | The prototype uses Inter and Instrument Serif. Both are **SIL OFL 1.1**. Conventions §7 allows MIT, Apache-2.0, BSD, ISC, PostgreSQL and MPL-2.0; "anything else needs an ADR". ADR-0011 says Geist was kept because the demo's Manrope is OFL. But Geist is also OFL 1.1, so that reasoning is already inconsistent. `next/font` solves the CSP problem (§2.3), not the licence one. `pnpm check:licences` reads only npm dependencies, so it won't catch this. | **Settled 20 Oct**, see §1.1 |
| D3 | **Member colour palette** (Shaurya, Adarsh) | The prototype has **6** hex colours: Blue `#3a74c9`, Green `#2e9466`, Amber `#c97a26`, Plum `#a8509a`, Coral `#E58C75` and Sage `#A2AA8C`. The DB enum `member_colour` has **8** names (cinnamon, sage, coral, plum, sky, teal, gold, rose), each AA as text on white and written onto Google and Outlook events (ADR-0021, ADR-0022). White initials on the prototype's Coral (2.5:1), Sage (2.4:1), Amber (3.3:1) and Green (3.8:1) fail AA. | **Settled 20 Oct**, see §1.1 |
| D4 | **Trip page in MVP?** (Adarsh, Shaurya) | screen-map.md calls Family Week, School and Trip "the three jobs" (6D). The repo has no trip model at all. Book and pay depend on money, which is "later" per the scope and ADR-0010. | **Settled 21 Oct**, see §1.1 |
| D5 | **Reading your own WhatsApp chats** (Adarsh) | The prototype's "Your own WhatsApp" links the person's own account as a linked device and lets them pick the chats Otie may read (`/connections/groups`). ADR-0002 and ADR-0015 cover an Otie-owned number only. This is a new trust boundary: personal session keys and third parties' messages. | **Settled 21 Oct**, see §1.2 |
| D6 | **Copy that over-promises** (Shaurya) | See §6. The biggest are: "You can undo anything for 24 hours", plan "use left" with an 85% warning, Book and pay in Approvals and Vault, delete account "within 24 hours", and "Picked from how you write your mail". | Shaurya rules on each line. Our default is to say what the product does today. |
| D7 | **Children and parent-only pages** (Adarsh) | The prototype blocks children from Approvals, Family and Vault ("Only parents can open this"). Today children can open `/approvals` and `/family` (read-only), and `/vault` shows them one line. | (1) Keep today's access and only restyle. (2) Hide those pages from children's nav and show the "Only parents" gate. This is UI only; access stays server-side. |
| D8 | **Personality for children** (Shaurya) | The prototype offers children Direct, Warm and Playful. We offer them Direct, Study buddy and Playful (`STYLES_FOR`). There is no Study buddy otter outfit. | Ask Shaurya for an outfit and lines for Study buddy, or map it to an existing pose. |
| D9 | **Demo emails on real domains** (Adarsh) | The pinned copy used Maya's and Arjun's demo addresses on real mail domains. AGENTS.md forbids real emails in commits. | **Settled 20 Oct**, see §1.1 |
| D10 | **Foundation branch name** | `feat/otie-foundation` already exists locally and on origin. It has no commits of its own and sits on an old `launch` ancestor, 237 commits behind. | **Settled 20 Oct**, see §1.1 |

### 1.1 Settled on 20 Oct 2026 (coordinator, recording Shaurya's approval)

- **D1 Brand.** Adopt the prototype's palette and look. Shaurya's approval on 18 Oct and PR #17 are the brand ruling. Recorded as an amendment to ADR-0011 ("Amendment: the Otie UI").
- **D2 Fonts.** Inter and Instrument Serif under OFL 1.1 are allowed for fonts only, self-hosted through `next/font`. Recorded as [ADR-0028](../adr/0028-open-font-licence-for-self-hosted-fonts.md), which also corrects ADR-0011's Geist note. Conventions §7 now has a font list, and the licence gate's docs (ADR-0020, `scripts/check-licences.mjs`) say that fonts are governed by ADR-0028.
- **D3 Member colours.** Keep the DB's 8 names, restyle their shades in the prototype's look, and add two in the same style. Initials are dark where white fails AA.

  | Enum | Prototype name | Fill | Initials | White / ink contrast |
  |---|---|---|---|---|
  | sky | Blue | `#3a74c9` | white | 4.6 / 3.8 |
  | teal | Green | `#2e9466` | ink `#1C1917` | 3.8 / 4.6 |
  | gold | Amber | `#c97a26` | ink | 3.3 / 5.2 |
  | plum | Plum | `#a8509a` | white | 4.9 / 3.6 |
  | coral | Coral | `#e58c75` | ink | 2.5 / 7.0 |
  | sage | Sage | `#a2aa8c` | ink | 2.4 / 7.2 |
  | cinnamon | Cinnamon (new) | `#a0612f` | white | 5.0 / 3.5 |
  | rose | Rose (new) | `#b8466d` | white | 5.1 / 3.4 |

  **The calendar colours don't change.** Google colours are picked from `MEMBER_COLOUR_HEX` (@rift/core) by nearest match. With the new fills, cinnamon and gold would both land on Google's Tangerine. So `MEMBER_COLOUR_HEX` keeps the earlier AA shades, which are now the portal's `--color-member-*-text` tokens (coloured text on white cards). A test in `apps/web/lib/week.test.ts` keeps the two in step, and every member still gets a distinct Google colour and Outlook preset (ADR-0022).

  **Names (2026-10-22, prototype default):** the swatches say Blue, Green and Amber for `sky`, `teal` and `gold`, as the prototype does; the rest keep their enum name. One map (`COLOUR_NAME` in `apps/web/lib/style.ts`) serves every page.

  Member colour is never the only cue: the owner's name is always shown, which covers the light fills' low non-text contrast on the canvas.
- **Focus ring and grey text.** The focus ring and switch fill use `#0E7DB8` (4.5:1 on white, and above 3:1 on the canvas). 13px muted text uses `#6F6964` instead of `#78716C` (4.2:1 on the canvas).
- **Drawers.** Search params on existing pages (§2.1, §3).
- **D9 Demo emails.** The reference copy was scrubbed to `example.com` addresses, and three review sheets were regenerated (see the [design README](README.md)).
- **D10 Branch.** The foundation work is on `feat/otie-ui-foundation`, from `launch`. The stale `feat/otie-foundation` is left alone.

- **D4 Trip (21 Oct, Adarsh).** Option (2): build the Trip page for v1, without Book or pay. Recorded as [ADR-0029](../adr/0029-trip-page.md) and built on `feat/trip-page`: `/p/trip/[id]` with its own header entry, proxy matcher and return page (`?next=trip-<uuid>`), the trip model (trip, travellers, bookings and day items, picks, budget), `trip_summary` and `trip_save`, and the "Trip page from booking mail" routine at v2. No Book button, no per-page sharing (C10). The nav entry (S3) and Home's Trip tile (H5) are wired by the shell and Home packages.

### 1.2 Settled on 21 Oct 2026 (Adarsh)

- **D5 Own WhatsApp.** Built behind the API, per person, as [ADR-0030](../adr/0030-read-own-whatsapp-chats.md) (Accepted 2026-10-21, legal check Q26 pending):
  - **Parents only** link their own WhatsApp as a **read-only** linked device (no send path), and pick the **groups** Otie may read. Default: not linked, no groups. One-to-one chats aren't offered.
  - **Unlink keeps the data**: the keys are wiped, saved messages stay and those chats show "disconnected <date>"; a relink resumes after each chat's cursor. **Delete** (one chat or all) is a separate action.
  - The ops kill switch `OWN_WA_READ=0` pauses linking and the read tool; it is on by default.
  - The Connections page wires the JSON route `/api/own-whatsapp` (built 22 Oct on `feat/otie-ui-wiring`, N8 and N9): see ADR-0030 "As built" for the contract and the states. Onboarding (O3) is wired on the accounts step (22 Oct, `feat/otie-ui-onboarding`, WP9).

### 1.3 Settled on 22 Oct 2026

Adarsh approved these on 2026-10-22 (built on `feat/decisions-oct22`). Items marked *prototype default* had no earlier recommendation: they were chosen to match the prototype and are for Adarsh to confirm.

- **Trip page (ADR-0029 Accepted, Adarsh).** The routine's wider `note.write` is accepted; old v1 routines are left as they are; removing a mailbox, or its owner leaving, deletes the trip items filed from that person's mail (all of them: an item doesn't record which mailbox); mail items are labelled "Added by Otie from X's mail or chat"; "Booked" is the model's call in v1; a card number is hidden in the saved text ("•••• 4242") instead of refusing the save.

- **Website choices (Adarsh), already as built.** The own-WhatsApp kill switch shows "paused" to people who already linked, and their groups can't be changed while it is paused (ADR-0030 §11; `apps/web/lib/own-whatsapp.test.ts`). Undated trips count as upcoming, and every trip that isn't over is listed, with no cap (ADR-0029; `apps/web/lib/trip.test.ts`). "Make private" is portal-only (ADR-0022 amendment).

- **Member colour names** (*prototype default*). Sky, Teal and Gold are shown as the prototype's Blue, Green and Amber, everywhere: Settings, Family, onboarding and the Family Week drawer now share one map (`COLOUR_NAME`, `apps/web/lib/style.ts`). The enum names and calendar colours don't change.

- **Age rules, §6 #18** (*prototype default*). A child profile takes an age from 0 to 12, in the form and the server action; the database still allows 0 to 30, so older saved profiles keep their age until edited. Not built: the prototype's age (6 to 17) on a child's invite. Storing it needs an invite column and changes to creating, resending, renewing and redeeming invites, so invites still ask only for a name and a role.

- **Duplicate-child warning** (recommended after live run 3, accepted). Inviting a new child, or adding a profile, whose first name matches a child, profile or open child invite already in the family shows a warning once: "Aarav Lim is already in your family. If Aarav is the same child, open their profile and use \"has a phone now\", so they keep one School page…". The parent can go ahead ("Invite anyway" / "Add anyway"); two children may share a name. Turning a profile into a chat member ("has a phone now") never warns.

- **School tile counts on Home** (*prototype default*). Each School tile shows "N due" and "N late" from the stored page, then "<portal> needs a login check" or when it was updated (`schoolTile`). Home reads without asking for a refresh (`loadSchoolPage(…, { refresh: false })`), so viewing Home never starts portal reads; opening the School page still does.

- **Gateway handover wording** (*prototype default; the duplication noted after WP1*). The chat's answers to "Take it" / "Not now" and "Give it" / "Keep it" now come from the same function as the portal's "Asked of you" (`handoverAnswerMessages`, @rift/core); the gateway only adds the page link to a yes. No words changed.

- **Box template renewal before launch** (recommended after live run 3, accepted). Dev runs `otie-box-v4`; the re-fork of ADR-0016 §6a and a live v3 → v4 renewal check must be built before real households would need a template change, and production households are created on the release template. Recorded in ADR-0016 §6a and the [box-manager runbook](../engineering/box-manager.md) ("Template renewal before launch"). No infrastructure changed.

**Still open, for the user and Shaurya:** D6 (the §6 copy lines), D7 (children's access to Approvals and Family) and D8 (children's personality).

**Until D6 is settled:** when a ported screen would show a §6 line, it uses wording that matches what is built, and the change is logged in §6.1.

---

## 2. Hard constraints

### 2.1 Keep every existing URL

Links are already in people's WhatsApp chats: `/p/school/:child`, `/vault/check/[id]`, `/reconnect/[token]` and `/join/[token]`. No existing path is renamed, removed or turned into a redirect. The prototype's hash routes are mapped onto our paths in §3.

- **New nested paths are a trap.** Three files decide how a path is protected:
  - `next.config.ts` sends security headers to `/((?!p/).*)`, and adds the live-page entries (`no-store`, `noindex`) only for exactly `/p/week` and `/p/school/:child`.
  - `proxy.ts` matches `/family`, `/approvals`, `/automations` and `/p/week` **exactly**.
  - `lib/names.ts` `RETURN_PAGES` is an allowlist for `?next=`.

  So a new `/p/week/[item]` or `/p/trip/[id]` would ship with **no CSP and no `no-store`**, and `/family/invite` or `/approvals/[id]` would skip the optimistic sign-in redirect.
- **Rule.** Drawers and focus targets become **search params on the existing page** (`?item=`, `?member=`, `?edit=`), rendered by the server, so they work without JavaScript and can be shared. A genuinely new path (only `/p/trip/[id]`, if D4 says yes) must add a header entry, a proxy matcher and a return-page entry in the same PR, with a test.
- **Pages stay pages.** The prototype opens these as dialogs, but they stay pages: `/settings/leave`, `/connections/remove` and `/vault/add`. They can look like a dialog.

### 2.2 Access stays server-side

The prototype's **"Viewing as"** switcher and its `access()` function are review tools. They are not ported. Each prototype gate maps onto a check we already run on every request:

| Prototype gate | Ours today |
|---|---|
| `signin` (signed out) | `proxy.ts` sends you to `/signin?next=` (an allowlisted name), then `requireProgress`/`requireMember`/`currentUserId` in `lib/dal.ts` |
| `private` (signed in, not in this family) | `loadFamilyWeek` and `loadSchoolPage` return null or `private`, which gives "This page is private to its family." DB functions under `withUser`/RLS. |
| `parents` (child on a parents' page) | `/vault`: `loadVault` gives `kind: "child"`. `/vault/check/[id]`: `loadCheck` gives "This login check isn't yours". `/approvals` and `/family` are open to members today (D7). |
| child on another child's School page | `schoolChildren`/`schoolItems` (a child sees only their own), which gives private |
| `notshared` | No backend: there is no per-page sharing (§5 C10) |
| `left` | `/left` (after `leaveFamily` → `clearSessionCookie`) |
| `deleted` | No backend (§5 C11). `users.status = 'deleted'` is already treated as signed out. |
| `missing` | Next's `notFound()` and a restyled `app/not-found.tsx` (new file, no backend) |

Server Actions keep re-checking the session and validating input with zod. The UI never decides access.

### 2.3 Production CSP

Today's policy (`apps/web/next.config.ts`; not nonce-based because of Cache Components, ADR-0011):

```
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none';
base-uri 'self'; form-action 'self' <vault origin>; frame-ancestors 'none'
```

What the prototype does, and what happens to it under that policy:

| Prototype does | Under our CSP | How we port it |
|---|---|---|
| Google Fonts stylesheet `fonts.googleapis.com/css2?family=Instrument+Serif&family=Inter…` | **Blocked** (`style-src 'self'`) | `next/font/google` (`Inter`, `Instrument_Serif`; both exported by the installed Next 16.4). Fonts are downloaded at build time and served from `'self'`, with `display: 'swap'` and `adjustFontFallback`. Subject to D2. |
| Font files from `fonts.gstatic.com` | **Blocked** (`font-src 'self'`) | Same as above |
| `<link rel=preconnect>` to Google | Useless | Dropped |
| Inline `style` attributes (`style="--c:var(--p-maya)"`, meter widths, `left:…px` on the film stage) | **Allowed today** (`style-src 'unsafe-inline'`, needed for React `style`) | Port anyway to **classes and CSS custom properties**: member colour via `data-colour="coral"`, mapped in CSS to `--c`; meters via native `<meter>`/`<progress>`. Aim for zero `style=` in new components, so a future nonce CSP doesn't break them. |
| Inline `<script>` and JS-built HTML (`innerHTML`, hash router, localStorage state) | Same-origin scripts would run (`'unsafe-inline'`) | **Never injected.** The reason is design, not CSP: templated innerHTML, demo state in localStorage and hand-rolled focus traps. Pages are Server Components with our Server Actions. |
| Springs via WAAPI `element.animate()` with a JS-computed `linear(…)` easing | Not governed by CSP | Precompute the five springs the prototype uses as CSS custom properties: `--spring-pop` (.55, 3), `--spring-squash` (.45, 2.6), `--spring-rise` (.55, 1.8), `--spring-nav` (.75, 2.4) and `--spring-slide` (.6, 1.8). Each is `linear(…)` plus a duration, used by CSS transitions, `@keyframes` and `@starting-style`. Add an `@supports not (transition-timing-function: linear(0, 1))` fallback to `--e-pop`. No Motion library. |
| Word-by-word title reveal (JS splits words) | n/a | The server renders word `<span>`s, and CSS `:nth-child()` delays (up to 12 words) do the rest. No inline delay. Off under reduced motion. |
| Data-URI SVGs in CSS (select chevron, checkbox tick) | Allowed (`img-src data:`) | Keep, or move to `/public` SVGs |
| Otter PNGs (`assets/otie-*.png`, about 0.5 to 0.85 MB each, 9 MB in total) | Allowed (`img-src 'self'`) | Convert to WebP or AVIF at 2x display size into `apps/web/public/otie/`, and use `next/image` (served from `/_next/image`, same origin). |
| `fetch('/__edit')` (copy editor) | Would be blocked (`connect-src 'self'` on another origin) | Not ported. It's a prototype tool. |
| `backdrop-filter`, `color-mix()`, `:has()` | CSS only | Keep. All are supported in our target browsers (Safari 16.2+). |

**Acceptance for CSP:** zero `securitypolicyviolation` events on every route under `next build && next start` (§2.6).

### 2.4 Phone layout

- The onboarding (`index.html`) is the **1920×1080 launch-film composition**, scaled to the window. It has absolutely positioned elements and no phone layout.
- Ours must be responsive down to **390px**, with the film as the **desktop reference** at 1440 and 1920:
  - **≥ 1100px:** form column on the left and the Otie and profile-card column on the right, as in the film. The architectural grid lines are a CSS background.
  - **760 to 1099px:** one column. Otie peeks in the header and the profile card turns into a collapsed summary strip.
  - **≤ 760px:** one column with sticky actions in the thumb zone (today's `actionsClass`). Otie and the speech bubble share one row above the title, as the portal head does on phones.
- The portal (`portal.html`) already reflows at 1280, 1100 and 760. Its breakpoints and the reserved speech-bubble space (`qa/layout-polish/REPORT.md`) are the spec.

### 2.5 Reduced motion and keyboard (to match the prototype's checks)

- **Reduced motion:** `prefers-reduced-motion: reduce` sets every animation and transition to about 0. That reset already exists in `globals.css`; every new animation goes under it. Springs, word reveals, line drawing and the nav-indicator spring are all off. The prototype's in-page "Reduce motion" toggle is a review tool and isn't ported.
- **Keyboard:**
  - Skip link to `#main`.
  - `:focus-visible` on everything that can be focused.
  - After navigation, focus goes to the page title (`h1` with `tabindex=-1`).
  - Arrow keys move inside radiogroups (personality, segmented controls).
  - Escape closes the drawer or dialog, then the phone menu.
  - Focus stays inside a drawer or dialog (native `<dialog>.showModal()`) and goes back to the trigger on close.
  - Toggles are `role=switch`. Approvals uses tabs; Week (phone) uses day tabs.
  - Toasts and the speech bubble are `aria-live="polite"`.
- **Contrast fixes before porting (WCAG 2.2 AA):**
  - The focus ring and switch fill in sky `#38B6F0` are 2.0:1 on the canvas and need 3:1, so use `#0E7DB8` (4.5:1).
  - `.fine`/muted text `#78716C` on the canvas is 4.2:1, so darken it slightly for 13px text.
  - White initials on light member colours: see D3.

### 2.6 Acceptance

- Screenshots of **every route** at **1440, 820 and 390** wide, side by side with the prototype's screenshot of the same route and state.
- Ours run under **`next build` + `next start`**: production CSP, no dev overlay, fictional seed data from the dev stack.
- The prototype's come from `node qa/portal-check.mjs` (and `qa/check.mjs` for the onboarding), run against a `/tmp` extract (see [README](README.md)).
- Each work package adds its routes to an acceptance spec, `apps/web/e2e/visual.spec.ts` (Playwright; not in `pnpm check`).
- The spec also asserts:
  - no sideways overflow
  - no page errors
  - no CSP violations
  - the keyboard and reduced-motion checks in §2.5
- A sheet goes to Shaurya for each package.
- **Responsive (27 Oct):** `apps/web/e2e/responsive.spec.ts` (`pnpm e2e:responsive`) measures every route of `visual.spec.ts`, plus long-content (names, emails and titles at the database and form limits, a 35-letter word), empty, child, error and expired states, at 320, 360, 375, 390, 414, 430, 600, 759, 760, 768, 820, 1024, 1099, 1100, 1279, 1280, 1440 and 1920 wide, phone landscape (844×390) and a short window (1280×600). It asserts:
  - no sideways scroll, nothing escaping the viewport or spilling out of its card, and no text running out of its box or clipped (an ellipsis is allowed and recorded);
  - no overlapping controls, images in bounds and in proportion;
  - 44 × 44 tap targets and 16 px inputs on touch widths;
  - fixed and sticky bars covering neither each other nor the end of the page;
  - open drawers, menus and confirm dialogs fitting and scrolling at 320×568, 844×390 and 1280×600;
  - a visible focus ring that no sticky bar hides.
- **Shared rules it relies on (`globals.css`):**
  - `.otie-hit` gives a control drawn smaller than 44 px a 44 px tap layer;
  - `.otie-row-end` moves a row's trailing chip or button under the title below 480 px;
  - `.otie-actions` keeps sticky form actions above the phone tab bar;
  - phone `scroll-padding` keeps focus clear of the bars;
  - `overflow-wrap: break-word` applies on `body`, with `wrap-anywhere`, `min-w-0` or `grid-cols-1` where user content sits in a flex or grid cell.

---

## 3. Hash routes to our paths

| Prototype | Ours | Note |
|---|---|---|
| `#/home` | `/home` | |
| `#/approvals`, `#/approvals/:id` | `/approvals`, `/approvals?focus=<id>` | No new path |
| `#/family` | `/family` | |
| `#/family/:member`, `/family/invite`, `/family/add` | `/family?member=<id>`, `/family?invite=1`, `/family?add=child` | Drawers as search params |
| `#/connections` | `/connections` | |
| `#/connections/groups` | `/connections?groups=1` (C7, ADR-0030; wired 22 Oct) | A drawer, from `GET/POST /api/own-whatsapp` |
| `#/vault` | `/vault` | |
| `#/vault/add` | `/vault/add` (existing page) | Keep the page and its direct post to the vault origin |
| `#/vault/:id`, `#/vault/:id/edit` | `/vault?item=<id>`, `/vault/add?replace=<id>` (existing) | |
| `#/vault/check/:id` | `/vault/check/[id]` | Links in chats: unchanged |
| `#/automations`, `/automations/add`, `/automations/:id` | `/automations`, `/automations?add=1`, `/automations?edit=<id>` | |
| `#/settings` | `/settings` | Leave stays `/settings/leave` |
| `#/p/week`, `#/p/week/:item` | `/p/week`, `/p/week?item=<id>` | `?item` is lost after sign-in, because `?next=week` is a name, not a URL. That's acceptable. |
| `#/p/school/:child` | `/p/school/[child]` | Links in chats: unchanged. Our `child` key comes from `childKeys` (@rift/core), not the first name. |
| `#/p/trip/:id` | `/p/trip/[id]`, `/p/trip/[id]?item=<id>` | The id is a UUID. Header entry, proxy matcher and return page (`?next=trip-<uuid>`) added with a test (`lib/live-routes.test.ts`) |
| `#/signin` | `/signin` (and `/signin/email`) | |
| `index.html?step=1..5` | `/start`, `/start/accounts`, `/start/personality`, `/start/family`, `/start/school` | Steps are server-decided (`requireStep`) |

---

## 4. Route-by-route mapping

Backend names are exact exports. Here, "lib" means `apps/web/lib` and "db" means `packages/db/src`.

### 4.1 Shell and navigation (every page)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| S1 | Sidebar with groups: Home, Approvals (count) · Live pages · Family | a | Replaces `AppNav` (`app/_components/app-nav.tsx`). The count comes from `listApprovals`. **AppNav is missing on `/family` and `/p/*` today**; the shell adds it there. |
| S2 | Nav lists one "School · <child>" per child, and "My school" for a child | b | `schoolChildren` (db/school.ts) via `loadSchoolPage`/a small `listSchoolChildren` read |
| S3 | Nav "Penang trip" | c | C1. **Wired** (22 Oct): one "<title> trip" entry per trip that isn't over yet (`tripList` and `upcomingTrips`, in `loadShell`), keyed `trip:<id>`, which the page passes. |
| S4 | "Me" card: name, role, family | a | `getProgress`/`getFamily` (lib/onboarding.ts, lib/family.ts) |
| S5 | Phone top bar (menu, wordmark, approvals bell with badge) and bottom tab bar (Home, Week, School, Approvals or Settings, More) | a | Same data as S1 and S2 |
| S6 | Page head: eyebrow, serif title, subtitle, actions, Otie pose and speech bubble with reserved space | a | New `PageHead` component (§8.4) |
| S7 | Otie line varies by personality (direct, warm, playful) on every page | b | `household_members.style` (`chatStyle` enum) is already read by `getSettings`. The lines are new copy. Study buddy has no lines or outfit (D8). |
| S8 | Owner colours everywhere (avatars, week items) | b | `household_members.colour` (enum) via `myFamily`. Palette per D3. |
| S9 | Toast with Undo or Redo | a | Component only. Undo where it exists (H8) |
| S10 | Skip link, focus title on navigation, Escape closes, focus trap | a | §2.5 |

### 4.2 Home (`#/home` → `/home`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| H1 | Head: "Good morning, Maya" plus a count line | a | `app/home/page.tsx` already greets by time of day |
| H2 | **Today**: this person's calendar items on a timeline with a "now" line | b | `weekItems(tx, from, to)` (db/week.ts) through `loadFamilyWeek` (lib/week.ts), filtered to the viewer's items for today, plus `todayItems` (lib/activity.ts) for reminders and routines. Today, Home shows only reminders and routines. |
| H3 | **Tomorrow** (own items, and gaps for parents) | b | Same as H2 for tomorrow. Pickup gaps from `weekFlags` (@rift/core). |
| H4 | **Your live pages**: Week tile (mini grid, "N changes since you looked"), School tiles (due and late, login-check chip) | b | Week: `weekItems`, plus a **read-only** peek at `week_views`. `openWeek` marks the week as seen, so a non-marking read function is needed. School: `loadSchoolPage` (lib/school.ts). Today only a Family Week link is shown. |
| H5 | Trip tile with budget meter | c | C1. **Wired** (22 Oct): a tile per upcoming trip from `loadTripPage(...).view`: dates, the budget `<meter>` (shared with the Trip page) and `tripTileStatus`. No upcoming trip, no tile. |
| H6 | **Asked of you**: handover asks to this person, with "Take it" and "Not this time" | b | Read: `openWeekHandover(tx, userId)` (db/week.ts; granted to `rift_app`, returns the newest open ask). Answer: `answerWeekHandover` exists but is gateway-only. The portal needs a new **portal-action op** `week_handover_answer` (packages/core `PortalAction`, apps/toolhost) because the portal never acts itself (ADR-0010). For a list rather than only the newest ask, a list variant of the function is needed. |
| H7 | **Waiting for your yes**: approval cards with Yes and No inline | b | `listApprovals` (lib/activity.ts) and `answerApproval` (app/approvals/actions.ts → `askToolhost` op `approval`). Today Home shows links only. |
| H8 | **What Otie did** with Undo (calendar add or move on your own calendar, 24 h) | a | `recentActions` and `UndoButton` → `undoAction` (op `undo`) → `undoAction` (packages/tools/src/actions.ts) |
| H9 | Undo or Redo on *anything* ("You can undo anything for 24 hours"), Redo after undo | c | C4 |
| H10 | State: loading (skeletons) | a | `Loading` in `ui.tsx` and Suspense fallbacks |
| H11 | State: quiet day | a | Existing empty states |
| H12 | Maya, Arjun and Aarav each see their own | a | Already per user (`requireMember`) |

### 4.3 Approvals (`#/approvals[/id]` → `/approvals[?focus=id]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| A1 | Card: kind label, title, rows, exact text quote, Yes and No | a | `listApprovals` card text; `answerApproval`. Today the card body is the stored card text, not labelled rows. |
| A2 | Structured rows for **send mail** (To, From, Subject, exact text) | b | Fields are in `approval_requests` (the stored card and tool input), shown through `listApprovals`. Expose them as rows. |
| A3 | **Book and pay** rows (merchant, amount, card, cancellation) and "Yes, book" | c | C2 |
| A4 | **Accept invite** kind ("Yes, accept") | c | C3 (no calendar-RSVP capability) |
| A5 | States: waiting, doing (spinner), done, said no, expired | a | Status chips exist: Done, In progress, You said no, Expired, Didn't work, Waiting |
| A6 | State: failed, "It didn't go through. Nothing was charged." with "Try again" | c | Money wording is C2. Retry after a failure is not built. |
| A7 | **Undo after No** (re-open a declined card) | c | C4 |
| A8 | Tabs: Waiting and History (with counts) | a | History (the last 20) already exists as a section. It becomes a tab. |
| A9 | `/approvals/:id` focus and scroll | b | `?focus=<id>`. Data from `listApprovals`. |
| A10 | "Also in your WhatsApp chat. A yes in either place counts once." | a | True today (ADR-0010 as built: first answer wins) |
| A11 | Nothing waiting (empty) | a | Exists |
| A12 | Portal actions off: "Answer these in your WhatsApp chat" | a | Ours only (`portalActionsEnabled()`). Keep it, restyled. |

### 4.4 Family and access (`#/family…` → `/family[?member|invite|add]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| F1 | Members: avatar in colour, role, age, level, "Chats with Otie" or "Profile you manage" | a | `getFamily` (lib/family.ts → `myFamily`); `FamilyManager` |
| F2 | Member drawer `/family/:member` | b | `?member=<id>`. Same `getFamily` data. |
| F3 | Colour swatches with taken colours locked | a | Built: unique index `household_members_colour_uq`. Settings and the profile form disable taken colours. 23505 gives "colour taken". Palette per D3. |
| F4 | A parent changes **another chat member's** colour | c | C5. ADR-0021 lets a member change only their own colour; parents edit only `child_profile` (`saveChildProfile`). |
| F5 | Child profile edit (name, age, level) | a | `saveChildProfile` action → `saveProfile` → db `saveChildProfile` |
| F6 | Add a child profile drawer (`/family/add`) | a | Same form, `?add=child` |
| F7 | Invite drawer: name, role (child or co-admin), age 6 to 17 | a | `invite` → `inviteMember` → `createHouseholdInvite`. Today's age rules differ (§6). |
| F8 | Invite ready: link, Send on WhatsApp, Copy | a | `LinkPanel` (wa.me share from the parent's own WhatsApp) |
| F9 | Invites list: waiting, used, expired (Send a new link), revoked; Resend and Revoke | a | `resend` → `resendHouseholdInvite`; `revoke` → `revokeHouseholdInvite`; list from `schema.householdInvites` |
| F10 | Remove member with a confirm dialog | a | `remove` → `removeMember` → `removeHouseholdMember`. The `window.confirm` becomes our dialog. Consequence copy from `removalPlanLoss`. |
| F11 | **Undo** after removing a member | c | C4 |
| F12 | **Who can open each page** matrix and per-member page toggles | c | C10 |
| F13 | States: invite waiting, invite expired | a | Exist |
| F14 | School calendar links per child (ICS) | a | Ours only (`SchoolLinks`; `addSchoolLink`/`removeSchoolLink`). Not in the prototype; restyle in the same language (§7). |

### 4.5 Connections (`#/connections[/groups]` → `/connections`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| N1 | Mail and calendar accounts: provider, address, services, status chip | a | `syncAppStatuses` + `listConnections` (lib/connections.ts), `ConnectionRow` |
| N2 | State: checking (spinner while statuses load) | a | Suspense around the Composio status sync |
| N3 | State: needs sign-in or disconnected, with Reconnect | a | Reconnect link `/api/apps/connect?another=1&app=…` |
| N4 | "What the family sees": Family items, or Busy or free only | a | `shareConnection` → `setConnectionSharing` → `setAccountSharing` |
| N5 | Remove with a confirm, item count, "deletes what it read" | a | `/connections/remove` page and `removeAccount` → `removeConnection`. Deletion is immediate, so the copy changes (§6). |
| N6 | Add a Google or Microsoft account | a | Existing add rows |
| N7 | WhatsApp: "Your number, ending 4567 · since 16 Oct", Linked | b | `p.whatsappLinked` today. Last 4 digits and date from `channel_identities` (`externalId`, `verifiedAt`; the owner can select it under RLS) through a small read function. |
| N8 | **Your own WhatsApp**: linked device, chips for the chats Otie reads, Change chats, Unlink | c | C7. **Wired** (22 Oct, parents only): Link, then QR or code (no consent screen, ADR-0030 §8); linked, ended (each end reason) and paused states; picked groups as chips; saved groups with disconnected and "may be missing" lines; Unlink (keeps data); Delete one group's or all saved messages. **Any phone, many per parent** (Adarsh, 22 Oct; ADR-0030 §1): "Linked WhatsApp" lists every phone (whose it is, its label, its status, its groups; Change groups, Link again for the linker, Unlink, Delete); "Link another WhatsApp" asks whose phone (Mine, a child of the family, Someone else) and an optional name, then QR or a code (the code asks for the phone's number). The other parent sees the family's child phones. A former parent with saved data gets a delete-only view. Departs from the prototype's single "Your own WhatsApp" row |
| N9 | `/connections/groups` (pick chats Otie may read) | c | C7. **Wired** as the drawer `/connections?groups=<phone id>` (was `?groups=1`), one phone at a time. Groups only; `POST {action: "pick", linkId}` (ADR-0030) |
| N10 | AI plan card: name and tier, Connected | a | `listPlans`/`planName` |
| N11 | Plan needs reconnect, "Sign in again" | b | `SettingsPlanRow` actions `settingsPlanStart`/`settingsPlanCode`/`settingsPlanStatus` → `startPlanSignIn`/`sendPlanCode`/`pollPlan` (lib/plan.ts). Today they are on Settings and `/reconnect/[token]` only. |
| N12 | **Use left** meter "85% of this week's use, resets Monday 9am", and the 85% chat warning | c | C8 |
| N13 | Plan hit its limit, "back at …" | b | `ai_plans.limitedUntil` exists. A truthful replacement for N12. |
| N14 | "Use ChatGPT instead" | b | Add a second plan (same actions as N11), then `choosePreferredPlan` → `setPreferredPlan`. The copy must say "add", not "switch". |
| N15 | **Family plans** table: each member's plan and use, "Remind Arjun" | c | C9. Today parents get the own-plan share toggle (`sharePlan` → `setPlanSharing`), and that part is a. |
| N16 | "Otie picks the model for each task. There is nothing to choose." | a | True |

### 4.6 Vault (`#/vault…` → `/vault[?item]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| V1 | Pause all switch and paused banner | a | `pauseAll` → `setPaused` → `vaultSetPaused` |
| V2 | School logins list: site, for whom, via, last used, chips, avatars of who may use | a | `loadVault` → `vaultItemsMine`, `vaultStateMine` |
| V3 | **Booking sites** and **Payment** groups (Booking.com, card ending 4242, Stripe Link) | c | C13 (`vault_items.may_do` is constrained to `{read}`) |
| V4 | Item drawer `/vault/:id`: login, "never shown", for, saved by, last used, activity | b | `?item=<id>`. `vaultItemsMine` plus `vaultActivityMine` filtered to the item. |
| V5 | "Who may use it": a checkbox per parent | a | Ours is binary `use_by` parents\|me (`changeUseBy` → `setUseBy` → `vaultSetUseBy`). Restyle as two options; the prototype's per-person checkboxes are C13. |
| V6 | "What Otie may do": Read, Book, Pay | c | C13. Read only is a fixed label. |
| V7 | Edit | a | Existing "Change password" (`/vault/add?replace=`). Not offered for Parents Gateway. |
| V8 | Remove with a confirm | a | `removeVaultLogin` → `removeLogin` → `vaultRemoveItem`. Add our dialog (today there's no confirm). |
| V9 | Activity log, "Every use, with the result" | a | `vaultActivityMine` (the last 30) and `activityText` |
| V10 | Add a login (drawer) | a | `/vault/add` wizard stays a page. The form posts straight to the vault service (ADR-0025). Restyled. |
| V11 | Add a **card** | c | C13 |
| V12 | States: empty, paused | a | Exist |
| V13 | Child view | a | `loadVault` `kind: "child"` lead. Gate styling per D7. |

### 4.7 Login check (`#/vault/check/:id` → `/vault/check/[id]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| K1 | Waiting: "One step needs you", steps list | a | `loadCheck` → `vaultCheckView`. Kinds singpass, code and captcha (ours has code and captcha too; the prototype shows Singpass only). |
| K2 | "Open Singpass" button | c | Approval happens in the Singpass app; we have no deep link. The copy must say "approve it in Singpass on your phone" (§6). |
| K3 | Opening, approved, reading (progress) | c | `vault_checks.state` is only waiting, done or expired. C13. Our `AutoRefresh` (4 s) plus "Waiting" is the a equivalent. |
| K4 | Done: "Open Aarav's School page" | a | Exists ("Done, thank you"). Add the link to `/p/school/[child]`. |
| K5 | Expired, "Ask Otie to try again" | a | The expired state is a. The **retry** button is c, counted separately as K5c (no retry action; Otie asks again in chat). |
| K5c | (see K5) | c | C13 |
| K6 | Didn't work | c | No such state (C13) |
| K7 | Waiting for another parent ("Otie sends it only to the person who saved this login") | a | "This login check isn't yours" |
| K8 | Code entry (ours only) | a | Form posts to the vault service `/checks/code` with `signCheckToken`. Restyle; Shaurya to review (§7). |

### 4.8 Automations (`#/automations…` → `/automations[?add|edit]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| U1 | List: switch, name, schedule, who, last run and result | a | `listAutomations` (lib/automations.ts); `toggleAutomation` → `setAutomationOn`; `describeSchedule`, `outcomeLabel` |
| U2 | Last run failed, with a "Fix it" link | b | The outcome exists (`routineRuns`, "Couldn't run"). The link target (for example `/vault/check/[id]`) needs the failure reason mapped from the run. Small read. |
| U3 | Suggested for you, Add | a | `addSuggestion` → `addAutomation` (`SUGGESTED`, @rift/templates) |
| U4 | Edit drawer (time, frequency) | b | `?edit=<id>`. `editSchedule` → `editAutomation` (daily and weekly; refuses quiet hours) |
| U5 | Remove with a confirm | a | `deleteAutomation` → `removeAutomation`. Add our dialog. The daily summary can only be turned off. |
| U6 | Undo after removing | c | C4 |
| U7 | Add drawer with free text "What Otie does" | c | C12 (today: "describe new automations in chat") |
| U8 | Frequencies: weekdays, monthly, "When mail arrives" | c | C12 (ours: daily and weekly) |
| U9 | "Who hears about it" (several members) | c | C12 |
| U10 | States: none yet, a run failed | a | Exist |

### 4.9 Settings (`#/settings` → `/settings`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| T1 | How Otie talks: option cards, Recommended, sample line, and Otie changes outfit | b | `updateSettings` → `saveSettings` (`household_members.style`). Outfit and lines by style (S7). |
| T2 | Your colour (swatches, crossed out when taken) | a | Same form. Palette per D3. |
| T3 | Daily summary on or off, and time | a | `setSummarySettings`/`mySummarySettings` (db/summary.ts). Ours also has "How much" (full or less). Keep it (§7). |
| T4 | Quiet hours from and to | a | Same. Validation rejects a summary inside quiet hours. |
| T5 | Backup email switch | a | Stored only. Copy per §6. |
| T6 | AI plan, Manage | a | Plan list, add, sign in again, "Otie uses first" (`choosePreferredPlan`) |
| T7 | Leave the family (dialog) | a | `/settings/leave` page (`leavePreview` → `leaveFamilyPreview`; `leave` → `leaveFamily`). Styled like a dialog. |
| T8 | Delete my account and data (type DELETE) | c | C11 |
| T9 | Link to "Your account" (sign out everywhere, download data) | a | Ours only, `/account` (§7) |

### 4.10 Family Week (`#/p/week[/item]` → `/p/week[?item]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| W1 | Seven-day grid by owner colour, today column, "Free" | a | `loadFamilyWeek` → `weekItems`; `week-board.tsx`. Today the md+ grid has one row per person; the prototype has one column per day. |
| W2 | Phone day view with day tabs | a | Today's mobile day list |
| W3 | Filter by person (pressed buttons) | a | UI only, over the same data |
| W4 | "Changed since you last looked" chips | a | `openWeek` (week_views) |
| W5 | "Mark as seen" button, separate from opening | c | C14. Opening marks it as seen today. |
| W6 | "Needs a look": pickup gaps and clashes, "Find someone" or "Ask someone" | a | `weekFlags`, `freeParents`, `isPickup` (@rift/core) |
| W7 | Item drawer `/p/week/:item`: owner and colour, "was X's", source, "Otie added", shows on | b | `?item=<id>`, from `loadFamilyWeek` cards |
| W8 | Ask someone to take it, or "I'll take it" or "Take it from X" — **in the grid too** | b | `handOver` → op `week_handover` → `family_week_ask_handover`. Today it is in the mobile list only. |
| W9 | Pending ask on an item ("asked Arjun"), with "Waiting for Arjun" | b | `week_handovers` (status `asked`) exists. Needs a read function for open asks per item (only `openWeekHandover` per user exists). |
| W10 | "Cancel the ask" | c | C14 |
| W11 | State: loading | a | Suspense |
| W12 | State: empty week | a | Exists |
| W13 | State: a calendar failed, "Try now" | a | `notUpdated` notice; `refreshWeek` → `requestWeekRefresh` |
| W14 | Sources shown per item (mail, voice note, WhatsApp group, Parents Gateway) | a | Calendar and Otie-added sources exist (`noteOtieEvent`, "Added by Otie, from …"). WhatsApp-group and portal sources feeding the week don't. The c part is counted separately as W14c. |
| W14c | (see W14) | c | C15 (C7's reading is built; feeding the week is not) |

### 4.11 School (`#/p/school/:child` → `/p/school/[child]`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| L1 | Head: "School · Aarav", or "Your school week" for the child; child switch; Refresh | a | `loadSchoolPage`; child tabs; `refreshSchoolPage` → `refreshSchool` → `requestSchoolRefresh` |
| L2 | Filter chips with counts (All, Due, Late, Tests, Grades, Forms) | a | UI over `schoolSections` |
| L3 | Due and late list | a | Exists (Late, Due this week) |
| L4 | **Done** items in the list | b | `school_items.status = 'done'` exists. `schoolSections` (packages/core/src/school.ts) drops them; change the helper. |
| L5 | Tests, grades, forms (a parent signs), announcements | a | Exist |
| L6 | "New" badge after a refresh | b | `school_items.first_seen_at` exists. Compare it to the last view or refresh. |
| L7 | **Sources** panel (each source with last read and state) | b | `schoolState`, `schoolFeeds` (db/school.ts), `schoolPortalEntries` (db/vault.ts) |
| L8 | Login-check banner, with "Do the check" for the parent who holds it | a | Exists (`needsCheck`, `portalCheckHint`) |
| L9 | Child's own view of the banner ("Maya approves it on her phone") | a | Exists (no link for the child) |
| L10 | "Sign in Parents Gateway ↗" on a form | c | C16 |
| L11 | States: loading, portal error, nothing due | a | Exist |
| L12 | Journey 3: after the check, the page refreshes with new items | a | `/vault/check/[id]` done → School page (K4) |

### 4.12 Trip (`#/p/trip/:id`)

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| R1 | Short version, dates, travellers, Share | c | C1, built (ADR-0029): summary, dates and who goes. No Share (C10). |
| R2 | Flights and stay: booked, waiting, not booked, reference | c | C1, built: Booked, Not booked yet, No booking needed, Cancelled; the reference for parents and whoever forwarded it. No "waiting" (C2). |
| R3 | Day by day, one pick each | c | C1, built (picks set in chat). |
| R4 | Budget meter | c | C1, built: a native `<meter>` of booked prices in the budget's currency. |
| R5 | Book → Approvals | c | C2. Not built: a parent sees "Otie doesn't book or pay yet…" (§6.1). |
| R6 | Shared with (toggles) | c | C10. Not built: "Everyone in your family can open this page." |
| R7 | States: loading, all booked; children see status without Book | c | C1, built: loading skeleton, "Everything's booked" line and pose, children see statuses and no references. |

### 4.13 Sign-in, gates and not found

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| G1 | Sign in to see this page (Google, Microsoft) | a | `/signin` (`SignInButtons`: Google, Microsoft and **email**) |
| G2 | You're signed in, go to Home | a | `/signin` redirects a signed-in person to `?next` or their landing path. No page is needed. |
| G3 | Private to its family | a | `loadFamilyWeek`/`loadSchoolPage` private branch |
| G4 | Only parents can open this | a | D7. Vault child view and "check isn't yours". |
| G5 | Not shared with you | c | C10 |
| G6 | You left the family | a | `/left` |
| G7 | Account being deleted | c | C11 |
| G8 | We couldn't find that page | a | New `app/not-found.tsx` (no backend) |

The signed-out gates (G1, G6, `/signin/email` and `/join`) use sign-up's frame (`StartFrame`: logo bar, title, glass card, Otie on its disc on wide screens), not the portal's sidebar frame the prototype draws them in. Signed out there is no navigation, so the sidebar stood empty and the card sat off-centre beside it; this way "Continue with email" from `/start` also keeps the same page around it (2026-10-28).

### 4.14 Onboarding (`index.html`, five screens of nine)

The prototype's "1 of 9" order matches our admin order: sign-in (`/start`) → whatsapp → accounts → ai → profile → personality → family → school → done. It draws screens 1, 3, 6, 7 and 8.

| ID | Prototype | Bucket | Ours / what it needs |
|---|---|---|---|
| O1 | 1 Sign in: "Start your family space", Continue with Google or Microsoft, "Signed in as …" | a | `/start` (`SignInButtons`, also email). **Ported** (WP9): the film frame, Otie peeking with "Hi, I'm Otie." and the empty card. No "Signed in as": signing in moves on to step 2 |
| O2 | 3 Accounts: Gmail and Calendar, Outlook and Teams rows, Connect | a | `/start/accounts`: `shareAccount` → `setConnectionSharing`; `finishAccounts` → `finishAccountsStep`. **Ported** (WP9): connected accounts and the "Add" rows as cards, Otie with the mail |
| O3 | 3 Accounts: "Your WhatsApp · Class, swim, tuition, family · Link" | c | C7. **Wired** (WP9, 22 Oct): "Your WhatsApp groups (optional)" on `/start/accounts`, parents only (admin and co-admin; children never reach the step), while the kill switch is on. The Connections component itself (`OwnWhatsApp`, now with a `base` page): whose phone, QR or code, then the picker `/start/accounts?groups=<phone id>` (`GroupPicker`). No consent screen (Adarsh, 22 Oct). Optional: Continue still needs only a mail or calendar account. Not a step of its own (that would need a new `onboarding_step` value, a migration) |
| O4 | 6 How should I talk to you (Direct, Warm, Playful), Recommended, and the otter changes outfit | b | `/start/personality`: `choosePersonality` → `savePersonality`. "Recommended" is fixed today (D8, §6). **Ported** (WP9): `OptionCard`s; Otie's outfit and line (the style's `STYLE_COPY` sample) follow the checked radio in CSS (`:has()`), Study buddy in the school outfit |
| O5 | 6 Your colour on the family calendar (swatches) | a | Same page. Palette per D3. **Ported** (WP9): `Swatches` (a taken colour says whose); the disc behind Otie takes the checked colour |
| O6 | 7 Bring in your family: co-admin and child invites, child profile, "Send links on WhatsApp" | a | `/start/family` (`FamilyView`; `finishFamily` → `finishFamilyStep`). Links are shared one by one from the parent's own WhatsApp (§6). WP3's page, still on `Screen`: moving it into the frame is a wrapper swap (`StartFrame`, `SignUpCard`) for its owner. Its "Send on WhatsApp" is already one `wa.me` link per invite, right after Make or Resend (§6.1) |
| O7 | 8 School logins: portal, username, password in the page, "Save to Vault" | a | `/start/school` → `/vault/add?return=/start/school`. The password is typed only on the vault-service form (ADR-0025). WP7's page, still on `Screen` (same wrapper swap as O6) |
| O8 | Profile card filling in on the right (name, accounts, talks, colour, family, school) | b | **Built** (WP9): `SignUpCard` (app/start/_components) over `StartCard`: name and sign-in email, then a row per thing behind them: WhatsApp (chat with Otie), Gmail · Calendar, Outlook · Teams (`getProgress().apps`), WhatsApp groups (picked count, `loadOwnWhatsApp`, parents), the AI plan, Talks and Colour (once past personality), Family (avatars, `getFamily`). No city (we don't have one) and no School row yet (WP7's step). A strip of pills under the form below 1100 px |
| O9 | Film motion: line drawing, word reveal, otter pose springs, bubble | a | §2.3 (CSS only). **Ported** (WP9): the existing `otie-rule-*`, `otie-words`, `otie-rise`, `otie-pop` and `otie-in` classes; no new keyframes |
| O10 | Film layout at 1920×1080, with no phone layout | a | §2.4 responsive rebuild. **Ported** (WP9): `StartFrame` (app/_components/onboarding.tsx), one card in the DOM moved by grid areas; the step label is `stepNumber` (`"signin"` added for `/start`) |

### 4.15 Journeys that cross pages (screen-map.md)

| ID | Journey | Bucket | Note |
|---|---|---|---|
| J1 | Home → Approvals → Trip booked (Yes books, history, Undo cancels) | c | C1, C2, C4 |
| J1a | The same for a mail send: Yes on Home sends, the card moves to history | b | H7 and A8 |
| J2 | Family Week handover: ask Arjun, Arjun takes it from Home, the item turns his colour with "was Maya's" | b | W8, H6 (new op `week_handover_answer`). Colour write-through exists (ADR-0022). |
| J3 | School login check → School page refreshed | a | K1, K4, L12 |
| J4 | Pick Warm and Coral in Settings, and Otie and everything Maya owns change | b | T1, T2, S7, S8 |

### 4.16 Counts

| Bucket | Rows |
|---|---|
| a | 91 |
| b | 30 |
| c | 41 |
| **Total** | **162** |

Rows from §4.1 to §4.15. The two half-built features are split, with one row in each bucket (K5 and K5c, W14 and W14c). To recount, take every table row whose first cell is an ID such as `H2` or `K5c` and whose third cell is the bucket. The §1 and §5 tables use `D` and `C` IDs and aren't counted.

---

## 5. Bucket (c) register: what each needs

| # | Feature (rows) | Backend needed | ADR | Decision |
|---|---|---|---|---|
| C1 | **Trip page** (S3, H5, R1 to R7, J1) | Trip model (trip, travellers, bookings, day items, picks, budget) in the ADR-0022 page model. Extraction from booking mail (the prototype's "Trip page from booking mail" automation). Fixed URL `/p/trip/[id]` with headers, matcher and return page. | [ADR-0029](../adr/0029-trip-page.md) (and an ADR-0022 "As built" note) | Built 21 Oct (feat/trip-page), without Book or pay; nav (S3) and Home tile (H5) wired 22 Oct (feat/otie-ui-wiring) |
| C2 | **Book and pay** with merchant, amount, card and cancellation (A3, A6, R2, R4, R5, H history "Paid") | A payment capability (none exists; `booking.create` only), structured approval fields, a vault `may_do` beyond `read`, payment provider and PCI scope, cancellation flows. "Money is later" (scope). | ADR-0010 matrix rows, ADR-0017/0025 vault use, a new payments ADR | Keep out of v1 |
| C3 | **Accept a calendar invite** as an approval kind (A4) | A calendar-RSVP tool and capability (`calendar.invite` is for sending invites) | ADR-0010 matrix row | Shaurya: drop or keep |
| C4 | **Undo beyond own-calendar changes** (H9, A7, F11, U6; Redo; mail "please ignore" note; booking cancel) | Today: `action_executions.undo` inverses for calendar add and move only, 24 h (`undoAction`). Needs soft-delete windows for member removal and automation removal, an approval re-open, and no undo for sent mail (by design). | ADR-0010 undo section | Shaurya: copy says what can be undone |
| C5 | **A parent recolours another chat member** (F4) | A check in `saveSettings`/db for the household admin | ADR-0021 (a member owns their colour) | Adarsh |
| C6 | Study buddy outfit and lines (S7, T1, O4 for children) | Asset and copy only | — | D8 (Shaurya) |
| C7 | **Your own WhatsApp** linked device and **chats Otie may read** (`/connections/groups`; N8, N9, O3, W14c) | **Built (backend, API)**: a per-parent read-only linked-device session, a group allowlist per person (default none), messages stored in Postgres (not read in the box per message), unlink that keeps data, delete, the `whatsapp_chats_read` tool. **Connections UI wired** 22 Oct (N8, N9; feat/otie-ui-wiring). Onboarding (O3) wired 22 Oct (WP9, `feat/otie-ui-onboarding`) | [ADR-0030](../adr/0030-read-own-whatsapp-chats.md) (Accepted 2026-10-21); ADR-0002 §8 and ADR-0015 amended; threat model T33–T37 | D5 settled |
| C8 | **AI plan "use left"** meter and the 85% warning (N12) | Usage from the provider's subscription (not exposed for Claude or ChatGPT plans as far as we know; needs research). Only `ai_plans.limitedUntil` exists. | ADR-0005 | Shaurya: replace with N13 |
| C9 | **Family plans table** with other members' plan use and "Remind X" (N15) | A cross-member status read for parents (status only, never chats), a reminder message through the outbox to someone who has already messaged Otie (ADR-0002) | ADR-0021 (what parents may see) | Adarsh: plan-sharing rules |
| C10 | **Per-page sharing**: "Who can open each page", "Not shared with you", "Shared with" on Trip (F12, G5, R6) | A page-share table and checks inside `app_private` live-page functions. Today Family Week is family-wide and School is parents plus that child. | ADR-0022 amendment | Adarsh |
| C11 | **Delete account** (T8, G7) | A purge workflow (DBOS) across RLS tables, boxes, connectors and the vault. "No Delete my account until the purge job exists" (Adarsh, 2026-10-12). | ADR-0007 data deletion | Adarsh: v1 or later |
| C12 | **Automations**: free-text add, weekdays, monthly, mail-event triggers, several recipients (U7, U8, U9) | Routine trigger types beyond daily and weekly (`firstOccurrence`), event subscriptions on mail, recipients per routine | ADR-0006 (workflows) | Shaurya: trim to daily and weekly plus suggestions |
| C13 | **Vault beyond read-only school logins**: booking sites, cards, Stripe Link, may book or pay, per-person "who may use", check states approved, reading and didn't work, retry, "Open Singpass" (V3, V6, V11, K2, K3, K5c, K6) | `may_do` beyond `{read}`; `use_by` beyond parents\|me; more `vault_checks.state` values; a retry action | ADR-0017, ADR-0025 (and the legal check before real accounts) | Adarsh |
| C14 | Week: "Mark as seen" separate from opening; cancel an ask (W5, W10) | A `week_views` write without opening; handover status `cancelled` and an op | ADR-0022 (small) | Shaurya: needed? |
| C15 | Family Week fed by WhatsApp groups, voice notes and school portals (W14c) | Week sources beyond calendars and Otie-added events. From WhatsApp groups: designed in ADR-0030 §6 (in batches inside the week refresh or the daily summary run, never per message), not built | ADR-0022, ADR-0030 | Q26 legal check |
| C16 | "Sign in Parents Gateway ↗" on School forms (L10) | No web deep link we can rely on (Parents Gateway is an app with Singpass) | — | Shaurya: show "Sign it in Parents Gateway" as text |

---

## 6. Copy that promises behaviour we don't have (for Shaurya to rule on)

Each line gives the prototype copy, then what is true today.

1. **Home:** "You can undo anything for 24 hours." Only calendar adds and moves on your own calendar, with no guests, can be undone within 24 h. Sent mail can never be undone.
2. **Home and Approvals:** undoing a send "sends a short note: please ignore the last mail". Not built (C4).
3. **Approvals head:** "Otie asks before it sends, accepts, books or pays." Ours asks before sending mail outside the family, inviting people, booking or paying (ADR-0010). There is no "accept" kind and no payment path.
4. **Approvals:** "It didn't go through. Nothing was charged." / "Try again". There is no charging and no retry.
5. **Approvals history:** "Paid", "Piano lessons, S$180". Money is later.
6. **Connections remove:** "deletes the N items it read **within 24 hours**". `removeConnection` deletes **now**. Also "Items you already shared stay on the family calendar **until you remove them**". Ours: they stay on the family calendar.
7. **Connections plan:** "85% of this week's use · Resets Monday 9am" and "Otie tells you in your chat at 85%". No usage data (C8).
8. **Connections plan:** "Use ChatGPT instead … Your chats and automations move to that plan." Ours adds a second plan and lets you choose which Otie uses first.
9. **Connections:** "Your own WhatsApp … Otie reads only the chats you pick" and the "4 groups" in onboarding. Built, groups only (D5 settled, ADR-0030); Connections and onboarding wired 22 Oct. Say "groups", not "chats".
10. **Family plans:** "Remind Arjun", and seeing each member's use. Not built (C9).
11. **Settings:** "Delete my account and data … Otie deletes what it read within 24 hours." Not built (C11).
12. **Settings:** "Backup email: If WhatsApp is down, the same message and link go to your email." Stored only; sending isn't built.
13. **Settings, quiet hours:** "No messages from Otie, except a login check you started." Quiet hours are applied to scheduled routines (worker). The login-check exception is unverified; please confirm the intended rule.
14. **Settings and onboarding:** "Recommended from how you write your mail" / "Picked from how you write your mail." Today "Recommended" is fixed (direct for parents, study buddy for children) until Phase 2 reads mail.
15. **Settings, for a child:** Warm is offered. Children get Direct, Study buddy and Playful (D8).
16. **Settings colour:** "on Family Week **and the family calendar**". True for events without guests only (ADR-0022 skips events with guests).
17. **Family:** "Who can open each page", "A parent can share it from Family and access", "Only the people you pick can open this page". There is no per-page sharing (C10).
18. **Family invite:** age 6 to 17 for a child with a phone, and 0 to 12 for a profile. Since 2026-10-22 the child-profile form allows 0 to 12, as the prototype does (§1.3). Invites don't ask for an age yet.
19. **Onboarding family:** "Send links on WhatsApp" (one button for everyone). Each link is shared from the parent's own WhatsApp (wa.me), one at a time. Otie never messages someone who hasn't messaged it first (ADR-0002, ADR-0015).
20. **Onboarding progress:** "1 of 9". The step count depends on role: admin 7 steps after sign-in, plus done; co-admin 6; child 2. The label should come from `stepNumber`.
21. **Vault:** "Logins **and cards** Otie uses", "Add a login or card", "a card so it can pay after your yes", Book and Pay. Read-only school logins only (ADR-0025).
22. **Vault:** "Who may use it": any set of parents. Ours: "only the parent who added it" or "both parents".
23. **Login check:** "Open Singpass", "Keep this page open. It moves on by itself." (approved, reading). Ours: approve in the Singpass app; the page refreshes until it's done. There are no intermediate states.
24. **Login check expired:** "Ask Otie to try again". There's no retry; Otie asks again in chat when it next needs a read.
25. **School error:** "Otie tries again in 15 minutes." The School page refreshes daily (ADR-0022); 15 minutes is Family Week's cadence.
26. **School empty:** "Otie checks SLS … every day and tells you when something new comes in." Daily reads are right, but proactive "new item" messages aren't built.
27. **Family Week:** "Updated 5 min ago, from every connected calendar, school portal **and chat**." Calendars and Otie-added events only (C15).
28. **Automations:** "When school mail arrives", "Every month", "Who hears about it", "say it in your own words" (in the portal). Daily and weekly only; free text goes through chat (C12).
29. **Automations:** "You can add it again later" with Undo. There's no undo; you can add it again from suggestions.
30. **Trip:** built without Book or pay (D4, ADR-0029). "Book", "Waiting for your yes", "Shared with" and "Only the people you pick can open this page" are not shown; see §6.1.

### 6.1 Ported wording (until D6 is settled)

Where a ported screen would show one of the lines above, it says what is built. Each package adds a row when it ports a screen.

| Screen | Prototype line (§6 #) | Ported wording | Package |
|---|---|---|---|
| Home, "What Otie did" | "You can undo anything for 24 hours." (#1) | "Calendar changes Otie made for you can be undone for 24 hours. Sent mail can't be." | WP0 (Home as the proof page) |
| Approvals, head | "Otie asks before it sends, accepts, books or pays." (#3) | "Otie asks before it sends mail outside the family, invites people or books. The same request is in your WhatsApp chat." | WP2 |
| Approvals, failed / declined card | "It didn't go through. Nothing was charged." + "Try again"; "Undo" after No (#4, A6, A7) | Not shown: a failed card is "Didn't work" in History; no retry, no undo after No | WP2 |
| Approvals, card footer | "Also in your WhatsApp chat. A yes in either place counts once." | Same, plus "Open until <time>" (cards expire) | WP2 |
| Home, live pages | School tiles "1 due · 1 late", "SLS needs a login check"; Trip tile (C1) | As the prototype (2026-10-22): "N due", "N late", then "<portal> needs a login check" or "Updated …", read from the stored page without asking for a refresh (portal reads cost VM starts; opening the page refreshes). A child who can't be read shows the plain description. The Trip tile is wired (next row) | WP1, feat/decisions-oct22 |
| Home, Trip tile | "Hotel booked", "Hotel waiting for your yes" (parent), "Hotel not booked yet" (C2) | Statuses only, no "waiting for your yes" (no Book): "Everything’s booked", "Stay not booked yet" (a booking's kind is "stay", not always a hotel), "N of M bookings booked", "No bookings yet". The meter shows only with a budget; the tile is titled like the nav, "Penang trip" | Wiring (feat/otie-ui-wiring) |
| Home, Family Week tile | "3 changes since you looked" | Same, from the last look (`week_last_seen`); "Open it to see this week." if never opened | WP1 |
| Home, Asked of you | "Take it" / "Not this time" | Same; for an "I'll take it" ask to the owner, "Give it" / "Keep it" (the chat's buttons) | WP1 |
| Home, Today | "Otie spotted this" on a gap | "Needs someone · Family Week" (only pickup gaps on other people's items, parents only) | WP1 |
| Family Week, head | "Updated 5 min ago, from every connected calendar, school portal and chat." (#27) | "Updated 5 min ago, from every connected calendar." (plus "Refreshing now." while a refresh is due) | WP5 |
| Family Week, empty | "When school mail, calendars or chats add something, it shows here…" (#27) | "When a connected calendar has something on, it shows here in its owner's colour." | WP5 |
| Family Week, item drawer "Shows on" | "Family Week and the shared family calendar, in the owner's colour" (#16) | "Family Week, in the owner's colour", with "After a handover, Otie also sets the new owner's colour on the calendar event, unless it has guests." | WP5 |
| Family Week, waiting ask | "Otie asked in Arjun's chat. Both of you hear when it's settled." + "Cancel the ask" (C14) | "Otie asked in Arjun's own chat. If they say yes, it changes to their colour." No cancel (only the asker hears the answer, in their chat) | WP5 |
| Family Week, changes strip | "Mark as seen" (C14) | Not shown: opening the page marks it as seen | WP5 |
| Family Week, a calendar failed | "Otie tries again in 15 minutes." (#25 style) | "Those items are as they were at the last good read." with "Try now" (asks for a refresh) | WP5 |
| Family, head | "Who is in the Tan family, their colours, and who can open each page." (#17) | "Who is in your family, and everyone's colour." No "Who can open each page" panel or per-member page switches (C10). | WP3 |
| Family, invite drawer | Age 6 to 17 for a child, 0 to 12 for a profile (#18) | Profiles take an age from 0 to 12, as the prototype (2026-10-22, prototype default; "Use an age from 0 to 12. A child with a phone gets their own chat: invite them instead."). Invites still ask only for a name and a role: an invite has no age yet. School level stays free text (the prototype's level list would drop "Sec 2"). | WP3, feat/decisions-oct22 |
| Family, invite drawer and Add a child profile (not in the prototype) | — | Duplicate-child warning (2026-10-22): "<Name> is already in your family. If <name> is the same child, open their profile and use \"has a phone now\", so they keep one School page. If it's a different child, choose Invite anyway." For a profile: "… If it's a different child, choose Add anyway." The button becomes "Invite anyway" / "Add anyway" | feat/decisions-oct22 |
| Family, invites list | "Copy link" and "Send on WhatsApp" on a waiting invite | Not shown: Otie keeps only a hash of the link. "A link is shown only when it is made. Resend makes a new one, and the old one stops working." The link, Send on WhatsApp and Copy appear right after Make or Resend. | WP3 |
| Family, member drawer | A parent picks another chat member's colour (F4); Undo after Remove (F11, C4) | Colour is read-only for chat members ("Each person picks their own colour in Settings"); you change your own in Settings; a child profile's colour is in its profile form. No Undo: the confirm dialog says what happens. | WP3 |
| Connections, remove | "deletes the N items it read within 24 hours" (#6) | "Otie stops reading … now, and the connection is deleted. Otie also deletes the N items it saved from it for your family's pages." (Family Week, School, the profile scan and, for a mailbox, trip items from the person's mail; wording widened 2026-10-22) | WP4, feat/decisions-oct22 |
| Connections, accounts meta | "Read and write · asks before sending" (#3) | "Asks before sending outside the family" (ADR-0010 as built). | WP4 |
| Connections, AI plan | "85% of this week's use · Resets Monday 9am", "Otie tells you in your chat at 85%" (#7) | No meter. A plan at its limit says "At its limit" and "It hit its limit and is back <time>" (`ai_plans.limited_until`, N13). | WP4 |
| Connections, AI plan | "Use ChatGPT instead … Your chats and automations move to that plan." (#8) | "Add ChatGPT in Settings" (a second plan; Settings' "Otie uses first" picks the order). A signed-out plan of your own gets "Sign in again" here. | WP4 |
| Connections, WhatsApp and Family plans | "Your own WhatsApp", chats Otie reads (#9); Family plans table and "Remind Arjun" (#10) | Family plans: not shown (C9). Your own WhatsApp: wired later (next rows). | WP4 |
| Connections, Your own WhatsApp | Chip "4 chats"; "Change chats"; "Otie reads only the chats you pick and never posts in them." (#9) | "4 groups"; "Change groups"; "Otie reads only the groups you pick and never posts in them." (groups only, ADR-0030) | Wiring (feat/otie-ui-wiring) |
| Connections, link dialog | "In the live app you scan a code in WhatsApp, under Linked devices…" / "Link a demo phone" | "Link your WhatsApp": one line on the Linked devices steps, "Scan a QR code" or "Type a code", "Link", then the QR or code. No consent screen (Adarsh, 2026-10-22, ADR-0030 §8): what Otie reads, the 60 days, the ban risk, and unlink and delete are in the privacy notice and help | Wiring |
| Connections, group picker | "Chats Otie may read"; "Otie skips your one-to-one chats unless you pick them." | "Groups Otie may read"; "One-to-one chats aren’t offered. Taking a group out stops reading it; what Otie saved from it stays until you delete it." | Wiring |
| Connections, unlink | "Otie stops reading your N chats and leaves your Linked devices." Toast "Unlinked." | Same, plus "What it already saved stays, marked disconnected, until you delete it here or it’s 60 days old. Link again any time to carry on where it stopped." | Wiring |
| Connections, saved and delete (not in the prototype) | — | "Saved from your groups": each group with "Reading" or "Disconnected <date>", the saved count and "Messages between <time> and <time> may be missing"; "Delete" per group and "Delete all saved messages", each confirmed: deleted now, gone from backups within 14 days, anything on a family page stays. Ended links say why ("That wasn’t your own number…", "WhatsApp refused the link. Check your phone…", "Nothing was scanned or typed in time.", "logged out from your phone’s Linked devices"). Paused (kill switch off): "Reading your own WhatsApp is paused for now." with unlink and delete still there; hidden if there's nothing to unlink or delete | Wiring |
| Family Week, item drawer (not in the prototype) | — | A "Family item" chip, "It was handed over, so the family sees it in full." For the owner of its calendar, "Make private" with a confirm worded from that calendar's sharing: busy/free, "Your family sees it as busy again… and it can’t be handed over."; family items, "…still sees it in full. It stops being a family item…"; both "Any open asks to hand it over are cancelled. If whoever had it before has messaged Otie, Otie tells them in their own chat." (ADR-0022 amendment; the line to the previous owner decided by Adarsh, 2026-10-22). Portal only (2026-10-22) | Wiring, feat/decisions-oct22 |
| Settings, head line | "PTM Fri 4pm. Booked." | The chosen style's sample from `STYLE_COPY` (the same lines the chat uses), with that style's outfit. | WP4 |
| Settings, how Otie talks | "Recommended from how you write your mail." (#14); Warm for a child (#15) | "Recommended" stays fixed (Short and direct for parents, Study buddy for children); fine print "Only your own chat changes." Children are offered Direct, Study buddy and Playful. | WP4 |
| Settings, colour | "on Family Week and the family calendar" (#16) | "on Family Week, and on your calendar events that have no guests" (ADR-0022). | WP4 |
| Settings, quiet hours | "No messages from Otie, except a login check you started." (#13) | "No summaries or scheduled updates in these hours." | WP4 |
| Settings, backup email | "If WhatsApp is down, the same message and link go to your email." (#12) | "If WhatsApp is down, email me the same message. Your choice is saved now; backup emails start soon." | WP4 |
| Settings, leave or delete | "Delete my account and data … within 24 hours" (#11) | No Delete row (C11). "Leave the family" opens `/settings/leave`; "Your account" opens `/account` (sign out everywhere, download your data). | WP4 |
| Automations, head and add | "Each one tells you what it did"; "Start from a suggestion or say it in your own words"; "When school mail arrives", monthly, "Who hears about it" (#28) | Head: "They only read and tell you; anything that reaches other people still asks first." The add drawer lists the suggestions only, plus "Want something else? Describe it to Otie in your chat". The edit drawer changes time and day (daily and weekly only). | WP8 |
| Automations, remove | "You can add it again later" with Undo (#29) | "Otie stops running it. You can add it again from the suggestions." No Undo. | WP8 |
| Automations, a failed run | "Last run: SLS needs a login check" with "Fix it" | The run's own "what you must do" text for a blocked run, else "Couldn't run" or "Didn't finish". "Fix it" goes to Connections only when your plan or an account needs a sign-in; otherwise there is no link. | WP8 |
| School, couldn't-read banner | "Otie tries again in 15 minutes." (#25) | "This page shows its last good read until it works again." (no retry time; the page reads daily, Refresh asks now) | WP6 |
| School, nothing due | "Otie checks … every day and tells you when something new comes in." (#26) | "Otie reads <sources> every day. New things show up here." | WP6 |
| School, form row | "Sign in Parents Gateway ↗" button (C16) | A chip, "Sign it in Parents Gateway" (parent) or "A parent signs this" (child); no link | WP6 |
| School, "New" | New after the login check's refresh | New = first stored in the last day, after the page's first read; portal snapshots are never New. Not "since you last looked" (no school view record) | WP6 |
| Vault head and empty | "Logins and cards Otie uses …", "Add a login or card" (#21) | "School logins Otie uses to read your children's portals. The AI never sees a password.", "Add a login" | WP7 |
| Vault drawer, who may use it | A checkbox per parent (#22) | Two choices, "Both parents" or "Only me", changed only by the parent who added it | WP7 |
| Vault drawer, what Otie may do | Read, Book, Pay checkboxes (V6) | A fixed "Read only" chip: "Otie only reads. It never submits or signs anything." | WP7 |
| Vault, remove confirm | "… School page keeps what it already shows." | "Otie can no longer use it. What Otie read with it leaves <child>'s School page. Its activity stays in the log." (removal deletes the portal snapshot by cascade) | WP7 |
| Login check, waiting | "Open Singpass" button; "Keep this page open. It moves on by itself." (#23) | No button: "Open the Singpass app on your phone and approve the request. This page updates by itself when it's done." No approved/reading states | WP7 |
| Login check, expired | "Ask Otie to try again" button (#24) | No button: "Ask Otie again in your chat when you're ready, and it will try … once more." | WP7 |
| Vault drawer and login check, who has the link | "Otie asked Maya on WhatsApp", "Otie sends it only to the person who saved this login" (K7) | Per viewer (`vault_items_mine.check_by`, migration 0089). The parent it was sent to: "Otie sent you the link in your chat." with Do the check. The saver it wasn't sent to: "Otie sent the link to <name>. You saved this login, so you can do it here too." (ADR-0025). Any other parent: "Login check sent to <name>.", no link. A check goes to the saver, or to the asker when the saver has no chat with Otie | WP7, fix/vault-check-recipient |
| Login check, done | "The same news is in your WhatsApp chat." | Left out (the read's message goes to whoever asked, not always the checker) | WP7 |
| Trip, bookings and days | "Book", "Book · S$60", "Review and say yes", "Waiting for your yes" (C2) | No Book button. Statuses only: "Booked", "Not booked yet", "No booking needed", "Cancelled". A parent sees once: "Otie doesn't book or pay yet. Book it yourself, then forward the confirmation email to Otie and it shows up here." | Trip (ADR-0029) |
| Trip, Shared with | Per-person switches, "Only the people you pick can open this page." (#17, C10) | "Everyone in your family can open this page. Booking references show only to parents and whoever forwarded them." | Trip (ADR-0029) |
| Trip, Budget | "Booked so far. Hawker dinner and the gardens are free." | "Booked so far." plus how many priced things aren't booked, and that prices in another currency aren't counted | Trip (ADR-0029) |
| Sign-up, every step | "Save progress and exit" | "Finish later": it signs out, and signing in again resumes at this step. What the person picked on the current screen is saved only by Continue, so it doesn't say "save" | WP9 |
| Sign-up, progress | "1 of 9" on every screen (#20) | From `stepNumber` per role: admin 9 steps, co-admin 8, child 4 (`/start` counts the admin's) | WP9 |
| Sign-up, sign in (step 1) | "Sign in once. Otie sets up the rest." | "Sign in once. Then Otie walks you through the rest, one step at a time." (the steps still need the person) | WP9 |
| Sign-up, accounts | "Otie reads and writes. It asks before it sends, books or pays." (#3) | "Otie reads and writes. It asks before it sends mail outside the family, invites people or books." (as Approvals, WP2) | WP9 |
| Sign-up, accounts, your WhatsApp (O3) | "Your WhatsApp · Class, swim, tuition, family · Link"; card "WhatsApp · 4 groups" (#9) | "Your WhatsApp groups (optional)", "Class, swim, tuition and family groups. Skip it if you like: you can link a phone any time in Connections.", then the Connections flow and its wording (rows above). The card counts the groups actually picked | WP9 |
| Sign-up, personality | "Picked from how you write your mail. Each person chooses their own." (#14) | "Each person chooses their own. It only changes your own chat with Otie." "Recommended" stays fixed (direct for parents, Study buddy for children); "You can change both later in Settings." | WP9 |
| Sign-up, personality, Otie's line | "PTM Fri 4pm. Booked." per style | Each style's `STYLE_COPY` sample (the lines the chat and Settings use), not a booking | WP9 |
| Sign-up, family | "Send links on WhatsApp" (one button, #19) | Not ported here (WP3's page): each invite keeps its own "Send on WhatsApp" (one `wa.me` link, from the parent's own WhatsApp) right after Make or Resend. Otie never messages anyone first | WP9 (recorded), WP3 |
| Sign-up, done | "Your Family Week page is on its way: Otie sends the link in your chat as soon as it's ready." (ours, before WP5) | "Carry on in WhatsApp. Family Week is ready to open: it shows the family's week from the calendars you connected." with a Family Week link | WP9 |
| Landing | "It asks before it sends, books or pays." (ours) | "It asks before it sends mail outside the family, invites people or books." | WP9 |
| Sign in | "Sign in to see this page" / "Otie pages are only for family members." | "Welcome back" / "Sign in the way you did when you set up Otie." (it is also the plain sign-in page), with email as a third way in | WP9 |

---

## 7. Our pages the prototype doesn't draw

These are restyled in the same design language and **flagged for Shaurya's review**. Screenshots go on his review sheet before merge.

| Route | Today | Treatment |
|---|---|---|
| `/start/whatsapp` (step 2) | "Send Otie one message": reverse code, wa.me link, QR on desktop, polling | Film layout: the otter holds a phone (`otie-phone`) and the profile card shows WhatsApp. **New design needed.** |
| `/start/ai` (step 4) | "Bring your AI plan": Claude and ChatGPT cards, sign-in and code, share toggle | Option cards. Otie `think` pose. **New design needed.** |
| `/start/profile` and `/profile` (step 5, "What I learned") | Scan status, family and about-you items with Yes, Edit and Remove, Undo, suggested automations | Card list in portal style. **New design needed.** |
| `/start/done` (step 9) | "You're all set", things to try, 6pm summary toggle | First live page hand-off. Otie `celebrate`. **New design needed.** |
| `/start/sharing` (co-admin) | "Together doesn't mean everything is shared": per-account sharing | Reuses the Connections rows (N4) |
| `/join/[token]` | Invite preview, Accept with Google or Microsoft; used, expired (ask again) and error states | Gate card (G1 style). Otie `wave`. **New design needed.** |
| `/` | Signed-out landing, `ChatPreview` | Film sign-in look |
| `/signin/email` | Name and email, then a 6-digit code | Gate card |
| `/account` | Sign out everywhere, download my data | Settings panel style |
| `/c/[token]/confirm` | Before a chat connect link starts: whose Otie (first name, WhatsApp …42), Continue (OT-011) | Gate card |
| `/connected` | Result of a chat connect link (ok, cancelled, expired, unavailable, not-yours) | Gate card |
| `/reconnect/[token]` | Reconnect an AI plan from a chat link | Gate card with plan rows |
| `/connections/remove` | Remove confirmation page | Dialog-styled page (N5) |
| `/settings/leave` | Leave confirmation page | Dialog-styled page (T7) |
| `/vault/add` | Multi-step wizard posting to the vault service | Drawer-styled page (V10) |
| `/left` | You've left the family | Gate card (G6) |
| `/email/unsubscribe`, `/dev/google` | Utility and dev | Minimal restyle; dev page untouched |

---

## 8. Foundation plan (one shared branch, before any page package)

**Branch:** `feat/otie-ui-foundation`, from `launch` (D10 settled; the stale `feat/otie-foundation` is left alone). It merges into `launch` like every other branch until launch (AGENTS.md). Only this branch edits the hot shared files: `app/globals.css`, `app/layout.tsx`, `app/_components/ui.tsx`, `app/_components/app-nav.tsx` (which becomes the shell), `next.config.ts`, `proxy.ts` and `lib/names.ts`. The docs changes go in the same PR: ADR-0011 amendment (D1, D2), conventions §7 (D2), and this file.

### 8.1 Design tokens (`app/globals.css`, Tailwind v4 `@theme inline`)

Extend the existing `@theme inline`. Don't add a parallel CSS layer. Remap the semantic tokens (`ink`, `muted`, `line`, `brand`, `ok`, `warn`, `danger`…) in place, so pages that haven't been ported yet shift together.

- **Colour** (from `portal.css :root`):
  - canvas `#F1F0EC`
  - ink `#1C1917`, ink-2 `#57534E`, ink-3 `#78716C` (darkened for 13px text, §2.5)
  - line `rgba(28,25,23,.10)`, line-2 `#E4E2DD`, line-3 `#EEECE7`
  - sky `#38B6F0` (fills and decoration only), sky-ink `#0E7DB8` (text and focus), sky-bg `#E3F4FD`, sky-sel `#F3FAFE`
  - ok `#1F7A4C`/`#E4F3EA`, warn `#9A4A0B`/`#FCEFE0`, bad `#B42318`/`#FCEAE8`
  - button `#111`/hover `#262626`, skeleton `#E9E7E2`
  - Pending D1.
- **Member colours:** `--color-member-{8 enum names}` restyled per D3. Components get the colour from `data-colour`, never from inline style.
- **Type:**
  - serif title 58/1 (`-0.025em`); empty-state title 30; film title 76
  - sub 17; body 15/1.45; fine 13; eyebrow 13/600; panel title 16/600
  - option title 19/600; button 15/600
- **Spacing:**
  - gutter 48 (desktop) and 24 (card gap); side nav 252
  - head min height 188; `--say-w: clamp(270px, 23vw, 360px)`
  - panel padding 18/22/20
- **Radii:** card 18, option 14, button and input 12, small button 10, chip 13, pill 999, bubble 18.
- **Shadows:** `--shadow` and `--shadow-sm` exactly as in `portal.css`. Glass panel: `backdrop-filter: blur(16px)`.
- **Motion:** `--e-enter`, `--e-quint`, `--e-exit` and `--e-pop` cubic-beziers, and the precomputed `linear()` springs (§2.3).
- **Breakpoints:** 1280 (head layout), 1100 (two columns and sidebar), 760 (phone).

### 8.2 Fonts (`next/font`)

- `Inter` (variable) → `--font-sans`, and `Instrument_Serif` (weight 400) → `--font-serif`. Both come from `next/font/google`, self-hosted at build, with `display: 'swap'`.
- They replace Geist (and Geist Mono only if nothing needs mono). Blocked on D2.

### 8.3 Otter assets (`apps/web/public/otie/`)

- The 11 poses: wave, think, mail, phone, eyes, school, celebrate, peek, direct, warm and playful. Convert them to WebP or AVIF, sized for display (≤ 400 px wide at 2x), from about 9 MB down to well under 1 MB in total.
- Put a `poses.ts` map next to them: pose → file, plus `flip` and `peek` flags as in `portal.js`.
- Wordmark and favicon: compare the prototype's `otie-wordmark.svg` with `public/brand/otie-wordmark.svg` and keep one.

### 8.4 Page shell and navigation

- **`AppShell`** (a server component in the signed-in pages' layout):
  - **Sidebar ≥ 1100px:** Home, Approvals (count) · Live pages (Family Week, one School entry per child) · Family (Family and access, Connections, Vault, Automations, Settings), plus the "me" card.
  - **Phone:** a top bar with menu, wordmark and approvals bell, and a bottom tab bar.
  - **Built per request** from `getProgress`, role, `schoolChildren` and the `listApprovals` count. It reads cookies, so it sits inside Suspense under Cache Components.
- **The menu drawer** is the only client part of the shell.
- **The shell covers `/family` and `/p/*`** (missing today) and replaces `AppNav`.
- **`PageHead`:** eyebrow, title (focus target), sub, actions, `Otie` pose, and the reserved `say` area (three grid areas that never overlap, per REPORT.md).

### 8.5 Otie and the speech bubble

- `<Otie pose>` renders the pose image with a CSS spring entrance.
- `<OtieSays line>` is the bubble with a tail toward Otie. The text is server-rendered into the reserved space, so the head never moves. It pops in with `--spring-pop` and is `aria-live="polite"` for lines after an action.
- Lines are keyed by style: `say({direct, warm, playful, study_buddy})`, where the study_buddy line falls back to direct until D8 is settled.

### 8.6 Components (in place in `app/_components/ui.tsx`; keep today's exported names where possible)

| Component | Covers |
|---|---|
| `Card` | `.panel` with title, meta, body, flush and glass; two-column `.cols` grid with paired rows and `rows2` |
| `Drawer` | Native `<dialog>` with a side sheet (desktop) or bottom sheet (≤ 760). Open state comes from a search param; close does `router.replace`. Focus trap and restore come from `showModal()`. |
| `ConfirmDialog` | `role=alertdialog`, danger variant, optional type-to-confirm. Replaces `window.confirm` (Family remove) and adds confirms to Vault and Automations remove. |
| `Tabs` | Approvals Waiting and History; Week day tabs (phone) |
| `StatusPill` | Chips ok, warn, bad, sky, line, with dot and check icon. Replaces `StatusChip`. |
| `Button` | dark, ghost, quiet, link, danger, sm, wide, busy (spinner). Replaces `buttonClass`. |
| `Switch`, `Segmented`, `OptionCard`, `Swatches`, `Avatar`, `Field`, `Checks` | Forms (Settings, Family, Connections, Vault) |
| `EmptyState`, `Banner`, `Skeleton`, `Meter`, `Toast` (with action) | States |

Icons: the prototype's inline SVG set (1.8 stroke) or lucide-react, which is already a dependency. Prefer lucide where a glyph matches, so we don't fork an icon set.

### 8.7 Personality and colour theming hooks (backend exists)

- `household_members.style` → `data-style` on `<body>`. This picks the pose for "talk" pages and the line variant.
- `household_members.colour` → `data-colour` on avatars and items, and the viewer's own `data-me-colour`. Saved by `saveSettings`/`savePersonality`.
- No client state. A save is followed by `revalidatePath` and the new attribute comes back from the server.

### 8.8 Reduced motion

- Keep and extend the global `prefers-reduced-motion` reset in `globals.css`.
- Every `@keyframes`, spring and `@starting-style` entrance is declared so that the reset brings it to its end state.
- Acceptance runs once with `reducedMotion: 'reduce'`.

### 8.9 Foundation acceptance

- `pnpm check` is green.
- Every existing page still renders, in the new tokens with the old layout.
- The shell, head and components are shown on a dev-only `/dev/ui` page.
- `apps/web/e2e/visual.spec.ts` harness with the CSP-violation, overflow, keyboard and reduced-motion assertions.
- No `style=` in the new components.

---

## 9. Work packages (in parallel once the foundation lands)

Each package owns its routes, restyles its page in place, updates its own `apps/web/e2e/*.spec.ts` (the restyle breaks selectors), adds its routes to `visual.spec.ts` and sends Shaurya a 1440/820/390 sheet. None of them edits the foundation's hot files. A package that needs a token or component asks the foundation owner.

| WP | Area | Files | Backend additions (b only) | Depends on |
|---|---|---|---|---|
| WP0 | **Foundation** (§8) | `app/globals.css`, `app/layout.tsx`, `app/_components/ui.tsx`, `app/_components/app-nav.tsx` → `app-shell.tsx`, `public/otie/*`, `app/not-found.tsx`, `next.config.ts` (only if C1), docs: ADR-0011 amendment, conventions §7 | — | D1, D2, D3, D10 |
| WP1 | **Home** | `app/home/page.tsx`, `app/approvals/answer-buttons.tsx` (shared with WP2, owned by WP2), `lib/activity.ts`, `lib/week.ts` (read helper) | Today and tomorrow from `weekItems`; read-only `week_views` peek in db/week.ts; Asked of you via `openWeekHandover` (list variant) | WP0, WP5's `week_handover_answer` op |
| WP2 | **Approvals** | `app/approvals/*`, `e2e/portal.spec.ts` (approvals part) | Structured rows from stored fields; `?focus=` | WP0 |
| WP3 | **Family and access** | `app/family/*` (`family-manager.tsx`, `family-view.tsx`, `school-links.tsx`), `app/start/family/page.tsx` (shares FamilyView) | `?member=`, `?invite=`, `?add=` drawers | WP0 |
| WP4 | **Connections, Settings and account** | `app/connections/*`, `app/connections/remove/*`, `app/settings/*`, `app/settings/leave/*`, `app/account/*`, `app/reconnect/*`, `app/connected/*`, `lib/connections.ts`, `lib/settings.ts` | WhatsApp number read (`channel_identities`) in packages/db; plan sign-in rows on Connections; limited-until line | WP0 |
| WP5 | **Family Week** | `app/p/week/*` (`week-board.tsx`, `handover.tsx`, `actions.ts`), `lib/week.ts`, `packages/core/src/portal-action.ts`, `apps/toolhost` (portal handler), `packages/db/src/week.ts`, `e2e/week.spec.ts` | `?item=` drawer; handover in the grid; open-asks-per-item read; **new op `week_handover_answer`** (owned here, used by WP1) | WP0 |
| WP6 | **School** | `app/p/school/[child]/*`, `lib/school.ts`, `packages/core/src/school.ts` (`schoolSections` keeps done), `e2e/school.spec.ts` | Done items, New badge (`first_seen_at`), Sources panel | WP0 |
| WP7 | **Vault and login check** | `app/vault/*`, `app/vault/add/*`, `app/vault/check/[id]/*`, `app/start/school/*`, `lib/vault.ts`, `e2e/vault.spec.ts` | `?item=` drawer (item and activity); confirm on remove | WP0. Vault-service forms are unchanged (ADR-0025). |
| WP8 | **Automations** | `app/automations/*`, `lib/automations.ts` | `?edit=` drawer; failure → "Fix it" target | WP0 |
| WP9 | **Onboarding and the ways in** | `app/start/**` (all steps except family and school), `app/page.tsx`, `app/signin/**`, `app/join/[token]/*`, `app/left/*`, `app/profile/*`, `app/_components/sign-in-buttons.tsx`, `e2e/onboarding.spec.ts`, `linking.spec.ts`, `profile.spec.ts` | Profile-card summary (O8) | WP0; Shaurya's designs for §7 "new design needed" screens |
| WP10 | **Acceptance runner** | `apps/web/e2e/visual.spec.ts`, a script that runs the prototype's `qa/portal-check.mjs` against a `/tmp` extract and builds the side-by-side sheets | — | Starts with WP0 |

**Status (2026-10-21):** WP0 and WP10 are built on `feat/otie-ui-foundation`, with Home as the proof page.
- The other pages keep `AppNav` until their work package moves them onto `AppShell`.
- `pnpm e2e:visual` passes 50 of 50 under `next build` + `next start`: 16 routes at three widths, plus the keyboard and reduced-motion checks.
- Unported routes are captured as baselines for their work packages.
- **WP6 and WP7** (branch `feat/otie-ui-school`): School, Vault, the Vault item drawer (`/vault?item=`) and the login check are on the shell and in `visual.spec.ts` (seeded by `seedSchoolAndVault`). Backend: `schoolSections` gains a `done` section (the model's tool lists are unchanged), `schoolNewSince` for New, and migration 0088 (`vault_activity_mine` returns `item_id`). `/start/school` stays a sign-up screen (WP9's look); `/vault/add` is a card on the shell after sign-up, its vault-service form unchanged.

**Status (2026-10-21, `feat/otie-ui-family`):** WP3 (Family and access), WP4 (Connections, Settings, Your account, and the remove and leave pages) and WP8 (Automations) are on `AppShell`.
- Drawers: `/family?member=`, `?invite=1` and `?add=child`; `/automations?edit=` and `?add=1`.
- New shared controls in `app/_components/controls.tsx`: `Switch`, `Segmented`, `Swatches`, `OptionCard` and `SetRow`. They are native inputs, so forms post without script.
- Backend additions: `myWhatsAppLink` (packages/db), `myWhatsApp` in lib/connections, `limitedUntil` on `PlanView`, and `fixTarget`/`needsYou` in `lib/automations.ts`. No migration.
- `/reconnect/[token]` and `/connected` are gate cards inside `Screen`. They are reached from chat links without a session, so they stay off the shell.

**Status (2026-10-22, `feat/otie-ui-wiring`):** three finished backends are wired into the UI.
- **Trip (S3, H5):** a nav entry per trip that isn't over yet (undated trips count) and a Home tile per trip; the Trip page passes `trip:<id>`.
- **Family items (ADR-0022 amendment):** the Family Week drawer's "Family item" badge and "Make private", a new signed portal action `week_make_private` run by the toolhost as the viewer.
- **Your own WhatsApp (N8, N9; ADR-0030):** on Connections, parents only (a former parent sees a delete-only view), over `GET`/`POST /api/own-whatsapp`; any phone, several per parent, child phones shared with both parents (22 Oct); the picker is `/connections?groups=<phone id>`. O3 (onboarding) was deferred to WP9 and is wired there (status below).
- `visual.spec.ts` seeds Maya's linked WhatsApp and a family item, and adds `/connections?groups=1` and `/p/week?item=<family item>`. No migration.

**Status (2026-10-22, `feat/otie-ui-onboarding`):** WP9 (sign-up and the ways in) is ported to Shaurya's onboarding design (PR #17, final for now per Adarsh, 22 Oct; the reference copy already matched its head `1c8a311`).
- **Film frame** (`app/_components/onboarding.tsx`): `StartFrame` (top bar with the progress from `stepNumber` and "Finish later", the form column, and on wide screens the card, Otie on its disc and its line), `StartCard` and `SignUpCard` (O8), and `GatePage`/`GateCard` (the portal's gate: `PageHead` with Otie and one glass card).
- **Ported:** `/start`, `/start/whatsapp`, `/start/accounts` (with O3), `/start/ai`, `/start/profile`, `/start/personality`, `/start/sharing`, `/start/done` and `/` in the frame; `/signin`, `/signin/email`, `/join/[token]` (all states) and `/left` as gate cards; `/profile` on `AppShell` with `PageHead`. The §7 screens with "new design needed" use the film's frame and the §7 poses (phone, think, mail, celebrate, wave); they still go on Shaurya's review sheet.
- **Not here:** `/start/family` and `/start/school` stay on `Screen` (WP3 and WP7 own them); the flow switches frames for those two steps until their owners swap the wrapper.
- **O3** is wired (row above, ADR-0030 "As built"). `OwnWhatsApp`, `GroupPicker` and `GroupPickerFooter` take a `base` page (default `/connections`), so there is one copy.
- `visual.spec.ts` seeds one person per sign-up step (`seedSignUp`, Priya's own WhatsApp linked for O3, an invite to the Lee family) and adds every sign-up route, `/start/accounts?groups=`, `/signin/email`, `/join/:invite` and `/left`. No migration.

Out of scope until decided: Book and pay (C2), per-page sharing (C10), delete account (C11).

Order inside a package: tokens-only restyle → layout to the prototype → states → (b) additions, each as its own Conventional Commit with `pnpm check` green.
