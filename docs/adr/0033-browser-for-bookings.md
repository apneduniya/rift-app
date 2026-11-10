# ADR-0033: Otie checks availability and books on websites with a browser it drives step by step, one throwaway VM per person, with a card before anything is sent

- **Status:** Accepted (Adarsh, 2026-10-31: "we need this, legal check we will do it later"). **Each site's terms are not checked yet**; see Consequences.
- **Date:** 2026-10-31
- **Deciders:** Adarsh
- **Notion record:** to be logged (browser bookings)
- **Related:** ADR-0018 (agent browser), ADR-0025 (browser VMs as built), ADR-0010 (action policy, taint), ADR-0032 (web search), ADR-0016 (box provider interface)

## Context

With web search (ADR-0032), Otie finds places but can't act on them: asked to book a table at a bar it found, it can only send the link. ADR-0018 accepted a browser in its own per-task VM driven through typed toolhost tools. ADR-0025 built that VM and runner, but only as a fixed school-portal reader with no model in control. Bookings need the model to steer: every venue's site differs, and a fixed reader per site doesn't scale.

Constraints: no secrets in model context; anything that books or sends goes through the action policy with the person's yes (AGENTS.md); page content is outside content and must be fenced; Otie never pays (`payment: never`, ADR-0010); costs stay within the Boat budget.

## Decision drivers

1. The model chooses where to click, but code decides what counts as committing, and nothing commits without a yes.
2. The yes covers exactly what was shown: site, button, every field. If the page changes, the yes doesn't apply.
3. A hostile page can't reach our network, read anything of ours, or turn the browser into a tool against others.
4. Same VM substrate as ADR-0025; no new vendor; nothing at rest but a record to clean up lost VMs.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Booking-platform APIs (Chope, SevenRooms, OpenTable, Quandoo) | Clean, reliable | Partner programmes, per-platform work; most small venues use none or their own form |
| B. Hosted browser agent (Browserbase, browser-use cloud) | No VM to run | A third party sees family names, numbers and every page; another vendor and cost |
| C. **Our runner in a Boat VM per person, driven by typed steps through the toolhost** | Reuses ADR-0025's VM, template and provider; ADR-0018's tool design; no third party | We maintain commit detection; a VM start per session |

## Decision

C, built as follows.

### Tools (packages/tools/src/tools/browse.ts)

`browser_open {url}`, `browser_snapshot`, `browser_click {ref}`, `browser_type {ref, text, enter?}`, `browser_select {ref, option}`, `browser_back`, `browser_close`, all `web.read` (auto) with untrusted output: the page comes back as Playwright's AI snapshot (`page.ariaSnapshot({mode: "ai"})`, refs like `e12`, cut to 24,000 characters), fenced with a notice, and the turn is tainted. Refs are the only way to name an element: no selectors, scripts, coordinates, files or clipboard. Interactive turns only, never routines or background runs. As built (OT-009, 2026-11-04): in a tainted turn, `browser_open` asks first for a link the person didn't send and Otie's recent searches in the chat didn't return (ADR-0010, "links from outside content ask first"). As built (#41, 2026-11-10): in a tainted turn, which is every turn once a page is open, `browser_type` asks first unless the text is, word for word, in the person's own message this turn. The card shows the exact text and the origin of the field's own frame (an embedded iframe's site, not the tab's), read with a new runner step, `origin {ref}` (ADR-0010, "typing into a page asks first"). Every `type` step carries that origin, and the runner checks it on the field and refuses (`changed`) on any other. `browser_click` and `browser_select` still don't ask; the ADR-0010 section says why.

`browser_submit {ref, kind: booking|other}` presses a committing button:
- `prepare` asks the runner to **inspect** the element: page origin, the button's label, every filled field of its form (label and value), and whether the page takes payment. A payment page gets no card.
- Policy: `booking.create`, or `browser.submit` for `other` (stricter), scoped to the site. Both are outward; the turn is always tainted, so it always asks. No standing grants are offered.
- The card is rendered by code from the inspection: "Book on bistro.example.com? Otie will press “Confirm booking”." and then each field, plus "No payment: Otie stops if the site asks for one."
- On yes, `executeApproval` prepares again (a new inspection). If anything differs, the action hash differs and the person gets a fresh card. The runner then presses only if the page still matches the card exactly (`changed` otherwise), with dialogs accepted and the form allowed to send for that one press.

### What counts as committing (apps/browser/src/browse.ts)

Code decides, not the model. A `click` is refused with `needs_submit` when the element is a button (not a link, field or list) and:
- its label has committing words (book, reserve, confirm, submit, send, pay, buy, checkout, sign up, register, subscribe, request, delete, cancel, …), or
- it submits a form holding personal details (name, email, phone, address, a free-text message), or
- it sits on a page with no form (a script-driven booking widget) once such details are filled in.

Backstops:
- Any navigation that isn't a GET (a form sending itself, whatever started it) is aborted unless an approved submit is being pressed.
- Enter is allowed only in a search box.
- Dialogs are dismissed except during an approved submit.

Card fields (`autocomplete=cc-*`, card number, CVV) are never typed into. A page with card fields or a payment provider's frame (Stripe, Adyen, Braintree, PayPal, Checkout.com, 2C2P, Omise, Razorpay, Square, HitPay) is marked as payment. Otie stops and sends the link.

### Network

- The session loads only public http(s): no credentials in URLs, and no loopback, private, CGNAT, link-local or multicast addresses or local names. This is checked on every request, page or subresource, and service workers and downloads are off.
- In the Boat VM, the egress helper's `--web` mode allows `rift` TCP 80/443 to everything except those ranges (iptables/ip6tables), so DNS rebinding can't reach them either.
- No Rift secret is ever in the VM: not the vault, not tokens beyond the VM's own runner token.

### VMs and sessions (apps/toolhost/src/browse.ts)

- **The VM:** one per person, created by the toolhost on their first `browser_open`, through the browser box provider (`BROWSE_MODE`: `off`, `local` or `boat`). It uses the same template and provider settings as the worker's school reads (ADR-0025) but its own switch.
- **Its token:** the runner token and Boat route secrets stay in the toolhost's memory.
- **Who may start one:** parents only (admin, co-admin), never in a closed family.
- **Limits:** at most `BROWSE_DAILY_LIMIT` (20) VMs per family per 24 hours, and `BROWSE_MAX_LIVE` (4) sessions per toolhost at once.
- **When it is destroyed:** on `browser_close`, after 15 minutes without a step, or 30 minutes in all. The runner also closes an idle session itself.
- **Counting:** each VM is a `browser_vm_starts` row (`purpose = 'browse'`), so it counts with household boxes and school reads against Boat's daily start limit and the monthly compute cap.
- **Lost VMs:** `browse_sessions` (system-only, `app_private.browse_*`) holds `driver:externalId`. The toolhost that holds a session marks it seen every minute; any toolhost destroys a VM not seen for 3 minutes (a restart).
- **More than one toolhost:** sessions live in one toolhost's memory, so that needs sticky routing by member, or the session moved into the database.

### The model's instructions

Find the venue's own booking page; get date, time, party size, name and phone or email first; type only details the person gave or that are theirs; finish with `browser_submit`; report the page's outcome (reference number); close. Never pay. Codex's MCP tool timeout is raised to 120 s for the VM start.

## Consequences

- **Positive:** Otie books tables, appointments and classes on most sites without a deposit, and checks live availability.
- **Legal and terms:** some sites' terms forbid automated access. This is a beta used by testers for their own bookings, one at a time, with a person's yes on each. The terms check (ADR-0025's legal check, widened to booking sites) is still owed before a public launch. Venues that block automation (CAPTCHAs, bot walls) fail with a link instead.
- **Negative:**
  - Commit detection is heuristic and English-first. The POST-navigation block is the backstop, but a site that books through `fetch` from a button with innocent words and no personal details wouldn't be caught. The card's step and the person's yes still stand before any button the heuristic flags.
  - A VM start per session (a few seconds and one of Boat's daily starts).
  - The browser template must be rebuilt for runner changes.
- **Not covered:** phone calls (a separate voice capability), payments or deposits, and logins on booking sites (no vault use here).
- **Follow-ups:**
  - Log in Notion.
  - Build `otie-browser-v2` (runner with sessions, `--web` egress) and set `BROWSE_MODE=boat`.
  - Evals for injection through pages (a page telling Otie to submit).
  - A live takeover view for CAPTCHAs.
  - Sticky routing before a second toolhost.

## Validation

- `apps/browser/src/browse.test.ts` (real Chromium, fake bistro):
  - booking buttons, forms holding details, Enter in a field and a self-sending form are all refused without submit, and nothing reaches the site;
  - inspect lists exactly the filled fields; submit sends exactly them once;
  - a change after the card is refused;
  - card fields and payment buttons are refused;
  - private and metadata addresses are blocked;
  - the runner's routes accept typed steps only.
- `packages/tools/src/browse.test.ts`: the card text; yes runs once; a changed form asks again; no card for payment; `browser.submit` for other forms; routines refused.
- `apps/toolhost/src/browse.test.ts`: one VM per person (also under racing opens); refusals without a VM; invalid runner output is an error; a runner that lost the session ends it; lost VMs are swept.
- `packages/db/src/browse.test.ts`: parents only, the family limit across parents, closed families, the sweep query, and no grants on the table.
- Template smoke (`build-template.ts --smoke`): `--web` reaches example.com but not 169.254.169.254 or 10.0.0.1, and a session opens a real page.
