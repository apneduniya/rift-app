# Otie UI handoff for Adarsh — 18 October 2026

This folder contains the complete current clickable onboarding and family portal UI, including OT images, styles, interactions, fixture data, screen map, QA scripts and review screenshots. It is a standalone design and interaction reference for integration into Rift.

## Run

From this folder, run `node serve.mjs`, then open `http://localhost:4321/` for onboarding and `http://localhost:4321/portal.html#/home` for the portal. Windows users can double-click `start.cmd`. The runtime has no npm dependencies and needs Node.js 20 or newer. The server binds to localhost only.

For QA, use Node.js 22.12 or newer, run `npm ci`, and have Google Chrome installed (or set `PUPPETEER_EXECUTABLE_PATH`). Keep the server running, then run `npm run qa:journeys` and `npm run qa:layout`. Set `BASE_URL` if the server uses another port. QA dependencies are local to this folder; no film workspace is needed.

## Included

- Five approved onboarding screens: sign-in, accounts, tone/colour, family invite and school login. The onboarding composition scales from the original film layout.
- Home, Approvals, Family/access, Connections, Vault, Login check, Automations and Settings.
- Family Week, School and Trip pages, drawers, forms, approval states, sign-in and no-access states.
- Shared card alignment and spacing fixes, plus reserved space for OT's speech bubble across desktop, tablet and phone portal layouts.
- `screen-map.md`, the historical `qa/layout-polish/REPORT.md`, and four review sheets in `qa/layout-polish/review/`.

## Integration boundaries and gaps

All accounts, people, events and actions are fixtures, stored in browser localStorage. No real signup, OAuth, invites, WhatsApp messages, bookings, payments, approvals or Vault secrets are integrated. Approval/acceptance precedes the simulated booking or handover. Preserve these interaction boundaries when connecting real services.

This is the complete UI built so far, not every eventual onboarding step. WhatsApp-code verification, AI-plan selection, What I learned, first-live-page onboarding, invitee join pages and a dedicated phone onboarding layout remain unbuilt. The portal is responsive; the onboarding currently scales its desktop composition.

The local edit mode writes onboarding copy into `index.html`. Do not expose this development server publicly. Run the static UI inside the application after integration rather than deploying this edit server.

## Provenance

UI source copied from the clean local prototype at commit `27ef972` (layout implementation `c5961fe`, portal `00c9bae`, onboarding `39ebd70`). The UI source and images are preserved; this handoff adds portable QA dependency setup and documentation. The 90-second launch film is a separate workstream and is not included here.

Historical validation: 320 main geometry checks, 108 additional breakpoint checks, 33 journey checks and 10 form checks passed. The report distinguishes those original checks from fresh handoff validation; tests are evidence for the prototype, not proof of backend integration or production readiness.

## Fresh handoff validation

- All 23 UI/runtime/asset files compared byte-for-byte with the approved local source.
- Onboarding demo playback at 1440x900: no page errors; edit endpoint left the copy unchanged.
- 33 journey checks and 10 form checks passed; no page errors or overflow reported. Results are in `qa/handoff-journeys.json` and `qa/handoff-forms.json`.
- The booking test now waits for the completed booking state instead of a fixed delay; it reports failures with a nonzero exit code.
- `npm ci` dependency setup is portable; `npm audit` reported zero vulnerabilities.
- Fresh geometry checks: 162/162 passed at desktop 1440px, tablet 820px and phone 390px, with no page errors. See `qa/handoff-layout.json`.
