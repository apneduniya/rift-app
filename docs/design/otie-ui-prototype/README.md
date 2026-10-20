# Otie onboarding and portal (clickable prototype)

Two parts, one look:
- **Onboarding** (`index.html`): the five onboarding screens from the 18 Oct launch film (`docs/product/2026-10-18-otie-launch-film`), rebuilt as a page you can click through. Same layout, otter poses, timings and springs as the film. Approved 18 Oct.
- **Portal** (`portal.html`): the family portal and live pages (Home, Approvals, Family and access, Connections, Vault, Login check, Automations, Settings, Family Week, School, Trip, sign-in and no-access pages) in the onboarding's design language. It reflows from phones (390px) to wide desktops. Route-by-route mapping to the MVP scope: `screen-map.md`.

## Run it
From this folder, run `node serve.mjs` (Node.js 20+), or on Windows double-click `start.cmd`. It starts a local server and opens http://localhost:4321. Close the server window to stop it.
- Onboarding: http://localhost:4321/
- Portal: http://localhost:4321/portal.html#/home (also the **Portal** link in the onboarding's bottom bar)

## Use the onboarding
- Click through the screens as a parent would: sign in, connect accounts, pick how Otie talks and a colour, invite the family, add a school login.
- The bar at the bottom left jumps to any screen. **Play** runs the film's clicks. **Reset** starts over. **H** hides the bar.
- Keys: left and right arrows, 1 to 5, P play, R reset, E edit text. `?step=3` opens a screen directly.
- **Edit the words:** press E, click any text, type, press Enter. The change is written into `index.html` and logged in `edits.jsonl`. Esc cancels.

## Use the portal
- Every route is a link you can share or bookmark, for example `portal.html#/p/week/tue-swim` opens Family Week with that item's panel. Back and forward work. Escape closes panels and dialogs.
- The **Prototype** pill (bottom right, or the backtick key) switches who you are viewing as (Maya, Arjun, Aarav, signed out, not in the family), jumps to any screen, forces a state (loading, empty, error, expired and so on), turns on reduced motion and resets the demo.
- Journeys worth trying: say yes to the Penang hotel on Home and open the Trip page; ask Arjun to take Ethan's swim in Family Week and answer as Arjun; do the SLS login check from Aarav's School page; pick Warm and Coral in Settings and look around.

## Simulated, not live
All data is made up (`portal-data.js`) and kept only in this browser (localStorage). Nothing is sent, booked, paid or signed in. Where the live app would open another service (WhatsApp, Google or Microsoft sign-in, Singpass, Parents Gateway, Anthropic or OpenAI sign-in), the prototype says so and offers a demo step. The Vault never asks for a real password or card: it uses a demo fill.

## Files
- Onboarding: `index.html` screens and copy, `styles.css` look, `app.js` behaviour.
- Portal: `portal.html` shell, `portal.css` look, `portal.js` routes, demo state, motion, Otie, drawers and dialogs, `portal-pages.js` every page and action, `portal-data.js` the demo family.
- `assets/` the otter poses (GPT image generation) and the wordmark.
- `serve.mjs` the local server: live reload (CSS swaps in place) and the onboarding's edit endpoint. No dependencies.
- QA (run `npm ci` in this folder first; requires installed Google Chrome, or set `PUPPETEER_EXECUTABLE_PATH`):
  - `node qa/check.mjs 1440 900` plays every onboarding screen and screenshots it.
  - `node qa/portal-check.mjs` screenshots every portal route at 1440, 820 and 390 wide into `qa/portal/`, checks page errors, failed requests and sideways overflow, and runs the journeys above plus keyboard and reduced-motion checks.

## Not built yet
- Onboarding sign-up steps 2 (WhatsApp code), 4 (AI plan), 5 (What I learned) and 9 (first live page), invitee join pages, and an onboarding phone layout (it is the 1920x1080 film composition scaled to the window).
- Nothing is wired to a backend: no real sign-in, accounts, invites, approvals, Vault or WhatsApp.

## Engineering handoff
See [HANDOFF.md](HANDOFF.md) for scope, integration boundaries, verification and known gaps. QA accepts `BASE_URL` when running on a different port. The historical review report and screenshots are included; raw before/after captures are not.
