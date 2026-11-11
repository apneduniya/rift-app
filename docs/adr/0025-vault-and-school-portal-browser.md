# ADR-0025: Build the Vault for children's school logins and read school portals in a throwaway browser VM per task

- **Status:** Proposed (built 2026-10-18 on `feat/vault-browser`). **Not to be used with real school accounts until the legal check of the portals' terms is done** (see §Legal check)
- **Staging (2026-11-09, Adarsh and Shaurya):** reads are switched on for staging (`BROWSER_MODE=boat`, template `otie-browser-v2`, `otie-browser-v3` from 2026-11-10) for the first families, **before** the legal check, which is still open and owned by Shaurya. Production waits for it.
- **Date:** 2026-10-18
- **Deciders:** Adarsh (design); Shaurya (product scope)
- **Notion record:** Otie MVP scope (16 Oct), Part 7 (school portals, MIMS first) and Flow E1 (login check); to be logged
- **Related:** ADR-0017 (Vault), ADR-0018 (agent browser), ADR-0010 (action policy), ADR-0016 (box provider interface), ADR-0024 (School page), ADR-0021 (family roles)

## Context

The Otie MVP needs a child's school portal work (SLS through a MIMS login: assignments due, late and done, tests and grades) on the School page (ADR-0024), which calendar links and school mail don't cover. That needs (a) somewhere to keep the child's login and (b) a browser to use it. ADR-0017 set the rule "Otie can use a secret, never read it"; ADR-0018 (accepted 2026-10-17) put the browser in its own per-task VM. This ADR records how both were built for the MVP and what is still open.

Constraints:

- Credentials never enter model context, logs, screenshots or tool results (AGENTS.md hard rule).
- Anything that uses a saved login goes through the action policy (ADR-0010).
- The whole stack should cost about $60–70 a month for 50–100 users (Adarsh, 2026-10-18).
- Nothing may be tested against live MIMS or SLS before a legal check of their terms, except on staging, where Adarsh and Shaurya turned reads on for the first families on 2026-11-09. Production waits for the legal check.

## Decision drivers

1. The AI never sees, receives or can ask for a password or code.
2. A hostile portal page can't take a saved login, or anything else, out of the browser VM.
3. A parent stays in charge: approval before first use, "Always for this site", Pause all, removal and an activity log.
4. Cost per read small enough for the budget.
5. No vendor lock-in: browser VMs go through the same provider interface as household boxes.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Browser in the household box | No extra VM | The box's CLIs can read process memory and files; open-web egress breaks the box's allowlist (ADR-0018 §1) |
| B. Hosted browser service (Browserbase, etc.) | No VM to run | A third party sees the child's login and every page; extra vendor and cost |
| **C. Own runner in a throwaway VM through the box provider interface** | Secret never shares a VM with a model; no third party; same substrate as boxes; destroyed after each task | A few seconds to start a VM per read; we write and maintain the reader |

## Decision

Option C, built as follows.

### 1. The Vault (data and services)

- **Tables** (migrations 0069 `vault`, 0070 `vault_security`, 0077 `vault_verify` and 0078 `vault_verify_security`; numbers will change when merged after other branches): `vault_items` (a login per family member, bound to one exact https origin, a masked username hint, `use_by` = both parents or only the parent who added it, `may_do` = `read`, "needs a login check" state, last use and last read), `vault_households` (Pause all), `vault_activity` (codes only, never values), `vault_form_uses` (single-use form nonces), `browser_tasks`, `vault_checks` (Flow E1) and `school_portal_items` (the last portal read per child). All are system-only (RLS forced, no policies, no grants). Callers use `app_private` functions only. Only parents (admin, co-admin) reach them; children get `vault: not_allowed`.
  - When people leave (ADR-0021): a child's logins go with the child. A login only the leaving parent could use ("only me") is deleted, because nobody could ever use it again. Logins for both parents stay with the family. The leaving parent's open checks end.
  - A closed family (`household_open`) gets no reads: a request is refused (`vault: closed`), queued reads are failed and never claimed, and fills are refused.
  - A read nobody starts within 15 minutes ends as `not_started`, so the next request starts a new one.
- **Vault service** (`apps/vault`): the only process with the vault key (KMS key `VAULT_KMS_KEY_ID` in staging and production; a local key in development). It has two plaintext paths, plus one for codes:
  - `POST /logins`: the add-login form posts here **directly from the browser**, so the portal never receives the password. It needs a form token (10 minutes, single use) that the portal signs for the signed-in parent. The service encrypts `{username, password}` bound to `{household_id, item_id}` and stores it through `vault_store_item` as that parent.
  - `POST /fill`: the browser runner presents a task token the worker signed for one task. The service returns that login only while the task is live, only for the login's own origin, and never while the Vault is paused. Each fill is a use in the activity log.
  - `POST /checks/code` and `POST /check-code`: see Flow E1 below.
- **Portal** (`apps/web`): the `/vault` page (each person's logins, who may use them, read only, needs a login check, change password, remove, Pause all, activity), `/vault/add` (choose the person and portal, then a form that posts to the vault service; `VAULT_PUBLIC_URL` is in the CSP's `form-action`) and `/vault/check/:id`. `/start/school` now works: Add opens the same form and comes back to the step.
- **Pasted secrets** (gateway): typed messages, edits and voice-note transcripts are checked with `@rift/vault`'s detectors (password, code or OTP with context, card numbers by Luhn, NRIC/FIN by checksum, known API key prefixes; postal, PIN, promo and course codes are left alone) **before** they are stored. A match is replaced by `[hidden: …]`. In someone's own chat Otie answers with the `/vault/add` link and starts no turn. In a group the match is removed silently. A bare password with no "password:" before it can't be detected reliably; the reply and the prompt say logins go in the Vault only.

### 2. What the model sees and does

- Both tools are offered only where a browser worker runs (the toolhost's `BROWSER_MODE` is not `off`, the same switch as the worker). Otherwise `school_portal_read` says it can't read portals yet, before any card is shown or any read is queued.
- `vault_logins`: names only (whose login, platform, label, whether it needs a login check), plus the add link.
- `school_portal_read {child, platform: "mims"}`: code finds the saved login. The policy decides `vault.use` (outward, untrusted output, no unattended modes): **ask first per login and origin**. The card offers **"Always for this site"**. A code-checked "always" creates a 90-day `site` grant for exactly that login (`account` = the vault item id) and origin. A tainted turn asks again even with a grant.
  - **Known gap (closed 2026-10-18 by fix/turn-taint, ADR-0010 "taint is sticky for the turn").** A turn was tainted only by what it started with (a forward, a group, a file). A mail, calendar, Teams, Family Week or School read earlier in the same turn didn't count, so the "Always for this site" grant still applied after it. Now any tool with untrusted output, including this read, marks the turn (`turns.tainted_at`) before it runs. The grant doesn't apply for the rest of the turn, and the portal items reach the model fenced as untrusted. The tool queues a read and returns the items (as `untrusted_portal_content` with a notice), "needs a login check", or "reading, Otie will message".
- `school_summary` and the School page merge the last portal read at read time (`source kind: portal`). They don't write it into `school_items`.
- **School questions answer from the page first** (fix/run2-findings, live run 2 scenario 3). In run 2, "How is Mira doing at school?" first got "the School page is empty, add a login" when a login was already saved. On the rerun, Otie only raised the SLS card.
  - `school_summary` now also returns `sources`: the calendar links (host, last read), counts of items from school mail and from chat, and each portal with `login_saved`, `last_read` and a code-decided `read`. For parents, `read` is one of:
    - `offer`: a saved login with no good read, or one older than the page's 24-hour window;
    - `not_needed`;
    - `needs_login_check`;
    - `unavailable`: no browser worker.
  - Its empty-page text never suggests adding a login when one is saved.
  - The prompt and the tool descriptions say to answer from `school_summary` first. Offer a portal read only when `read` is `offer`, and call `school_portal_read` when the parent says yes or asks for one. Send `add_link` only for a login that isn't saved.

### 3. The browser VM and runner

- **One VM per family and portal origin** (as built 2026-10-18; narrowed to one origin by Adarsh the same day, migration 0079): the worker claims a family's queued reads of one site together (up to 5) and runs them one after another in one VM, because Boat's daily start limit counts starts, not reads. Each read still has its own task token, browser and redactor. Each VM start is recorded in `browser_vm_starts`, and `box_fleet_usage` counts those starts with household box starts against the daily start limit, and their run time as `small` compute against the monthly cost cap (ADR-0016 §8, `docs/engineering/cost-model.md`). The VM is created by the worker through a **second `BoxProvider` instance** (`BROWSER_MODE`: `local` = one runner process per read in development; `boat` = a Boat sandbox from the browser template `BROWSER_BOAT_TEMPLATE`, at the smallest size, with Boat's auto-stop at 20 minutes as a backstop). The worker **destroys** the VM after the read. For household boxes, the only automatic `destroy` is a closed family's box (ADR-0021 as built 2026-10-18); otherwise it stays a person's action. VMs left by a lost lease are swept (`browser_tasks_lost`), and so are VMs whose task row was deleted mid-read (a login, child profile or family going): a trigger keeps the VM reference in `browser_vm_leftovers`, which the same sweep destroys after 2 minutes (migration `0072_close_destroys_box_security.sql`).
- **The runner** (`apps/browser`, Playwright + headless Chromium) has a fixed HTTP API: start a task, get its status, cancel. No route accepts a script, a selector or a URL. The reader for each platform is code (`mims_sls`). The model never drives the browser.
- **Secrets**: the runner fetches the login from the vault service for its own task and types it into the page. It registers the login and any code with a redactor. Every status that leaves the VM goes through the redactor. If the output contains a secret (typed, URL-encoded, JSON-escaped or base64), the read fails with `redaction_blocked` and nothing is returned. If the page shows the password anywhere, the read is treated as hostile and stops the same way. No screenshots, HTML or page text leave the VM, only items validated by a strict schema (short plain titles, enums, ISO dates). The worker validates them again.
- **Origins**: every request outside the platform's allowlist is aborted, for pages and subresources alike (MIMS: `vle.learning.moe.edu.sg`, `idp.mims.moe.gov.sg`, `mims.moe.gov.sg`). Service workers and downloads are off.
- **Reaching the vault service from a VM**: in production the Boat VM reaches `VAULT_URL` over the internet. `/fill` and `/check-code` are public routes, but each one needs a task token (20 minutes, one task, one origin), and the database re-checks the task on every call. Put them behind the same Cloudflare route as the portal, rate-limited, and serve only those two paths there (`/logins` and `/checks/code` are posted from parents' browsers).
- **The browser template** must set `NODE_ENV=production` so the runner refuses `originMap`.
- **Development only**: `BROWSER_DEV_ORIGINS` maps the real origins to the fake portal. Both the worker and the runner refuse it in production.

### 4. Flow E1: login check

When the portal asks for Singpass or a one-time code, the runner reports `waiting_check`. The worker opens a check and messages **the parent who saved the login** (or, if they left, the parent who asked) in their own chat, with `/vault/check/:id`. The School page shows "needs a login check" and keeps the last read. What else it says depends on the viewer (fix/run2-leftovers, migration 0087: `school_portal_state.check_by`, parents only):
  - the parent who has the check: "Check it from the link Otie sent you", plus "Do it now";
  - the other parent: "<name> has the link";
  - a child: nothing more.

- **Singpass**: the parent approves in the Singpass app. The page moves on by itself and the read continues.
- If the parent who saved the login has never messaged Otie, Otie can't message them first (ADR-0002), so the check goes to the parent who asked (confirmed by Adarsh, 2026-10-18). The saver still sees the pending check on their `/vault` page and can do it from there.
- **Code**: the parent types it on the check page. That form posts **straight to the vault service** with a check token the portal signed. The portal signs it only after the database confirms the check is that parent's and still waiting. The service holds the code **in memory only**, for at most 5 minutes, and hands it once to that task's runner.
- If nobody does the check within 10 minutes, the read ends as `needs_check`: the last data stays, flagged, and the asker gets a message.
- CAPTCHA isn't handed off. The read fails and says so.
- **What the asker gets after a read** (fix/run2-findings, live run 2 scenario 10). Run 2 sent only "Read Mira's MIMS: 1 due" and a link. Now the asker gets a summary (`browserMessages.done`), built in code from the schema-checked items' fields and never from page text:
  - counts of due, late and tests, and how many items are new since the last read (no "new" on a first read);
  - up to 8 lines (late, due, tests, new grades), each with its subject, due date in the asker's time zone, and "(new)";
  - then the School page link.
  - **Title handling:** each title is cut to one line of at most 80 characters, with links replaced by `[link]`.
  - **What counts as new:** the worker reads the last snapshot's item ids and the asker's time zone first (`browser_task_known`, system only, migration 0085).
  - **Fencing:** the outbox payload carries `untrusted: "school portal"`. `gw_finish_outbox` stores that on the sent message (`messages.untrusted_source`, migration 0084). Later turns therefore treat the message like a forward: it taints the history, so a clean turn sees only the person's own words. A tainted turn sees the message fenced as `<untrusted source="school portal">`, and a quote of it is untrusted. The gateway's "last thing Otie said" check (for the one-tap answers to invite-renewal and handover asks) ignores it.
  - **Check-link wording:** the tool's "needs a login check" answer now says "Otie has sent you the link in this chat" when the check went to the asker (`browser_task_view.check_to_me`). Before, it said "the parent who saved the login has a link" even to that parent.


### 5. Cost per read

Boat `small` (2 vCPU, 4 GB) is $0.018 an hour, or $0.0003 a minute (docs.boat.dev/machines.md, read 2026-10-18). A read is about 2–3 minutes including boot, so about **$0.001 per read**. A read that waits the full 10 minutes for a check costs about $0.004. At 100 users, say 60 families × 2 children × 1 read a day, that is about 3,600 reads a month, roughly **$4 a month**.

Boat bills per second with no minimum per start (docs/engineering/cost-model.md, "Boat's billing increment").

**Measured on Boat, 2026-10-18** (`otie-browser-v1` on `small`, the live check below, fake portal only):

| What | Measured |
|---|---|
| VM start: create to the runner's first healthy answer | 7.7–12.4 s (5 starts; smoke test 13.3 s) |
| Boat create to `ready` | 1.4–2.1 s |
| VM lifetime per read (start record to destroy), including a Singpass wait | 12.4–23.4 s, 101 s for 5 reads |
| Cost per read at $0.018/h | ≈ $0.0001 (≈ $0.0005 for the 5) |
| Sandboxes left afterwards | 0 |

So a read costs about a tenth of the earlier estimate: 3,600 reads a month is about **$0.40**. What limits reads is the 200-starts-a-day limit, not cost (one start per family-and-site batch).

### 5a. The Boat template (`otie-browser-v1`, built 2026-10-18)

`apps/browser/deploy/boat/bootstrap.sh`, built and saved by `apps/browser/deploy/boat/build-template.ts` (runbook: docs/engineering/box-manager.md, "Browser VM template"). It contains:
- pinned Node and the runner bundle under `/opt/rift`
- Playwright's Chromium 1248 with its system libraries; Chromium's own sandbox stays on, with unprivileged user namespaces allowed in this VM only
- the runner as the systemd unit `rift-browser`: user `rift`, `NODE_ENV=production`, `127.0.0.1:4900`, started by the same `rift-install-token` contract as household boxes
- egress denied for `rift` from boot (loopback and DNS only); before each read the runner calls the root helper `rift-browser-egress` (its one sudoers rule) to allow exactly the vault service and that read's origins, by host and port
- fake-portal origins refused in it: the runner accepts `originMap` in production only with `BROWSER_DEV_ORIGINS_ALLOWED=1`, which only the throwaway dev-check copy (`otie-browser-devcheck`, deleted after the check) sets

Bootstrap takes 33–34 s; the saved template is 1.25 GB.

### 6. Legal check (before any real account)

MIMS, SLS and Singpass have their own terms of use. Automated access with a child's credentials, and Singpass for Parents Gateway, may be restricted. **Nothing here has been run against the live sites.** The reader's selectors are written against our fake portal (`apps/school-sim`) and will need the live spike. Before any real account is used, a legal review of each portal's terms must clear it and be logged in the Decisions Log. Parents Gateway has no reader until then.

### We will not

- put a password, code, or username in model context, tool input or output, logs, the database in clear, or a screenshot;
- let a model choose URLs, selectors or scripts for the browser;
- submit, change or sign anything on a portal (read only; `browser.submit` is not used);
- run a browser in the household box.

## Consequences

- Positive: a child's portal work reaches the School page and chat without the AI ever seeing the login, and a hostile page can at most fail its own read. Parents approve once per site, can pause everything, and see every use.
- Negative / accepted risks:
  - One VM runs up to five reads of the same family and the same portal origin in a row, so a hostile page can reach only reads of its own site, never another site's or another family's. Each read gets a fresh browser, task token and redactor.
  - We write and maintain a reader for each portal, and it breaks when the portal's markup changes (`layout_changed`). A cold VM adds seconds to each read. Pasted-password detection misses bare passwords with no context.
- Follow-ups:
  - legal check of the portal terms (Shaurya)
  - live spike against MIMS with a consenting test family once cleared
  - the production web image must get `VAULT_PUBLIC_URL` at build time, because Next.js writes headers, and so the CSP `form-action`, at build. There is no web Dockerfile yet; whoever adds one must pass it as a build argument (Adarsh)

### 7. Sign in once after saving (as built 2026-10-18)

After a parent saves a login for a portal Otie can read, the vault service queues one `verify` task (`vault_verify_item`) as that parent, unless the Vault is paused, the family is closed, or a read of that login is already under way. **It only signs in.** The runner (`verifyOnly`) stops once the portal has accepted the login, after any Flow E1 check, and returns no items. The worker stores none, and `browser_task_finish` leaves the last portal read and its time alone. Because nothing is read, it isn't a `vault.use` read, so it has no card: saving the login on the portal is the parent's own act. It isn't a tool call either: no model is involved and no untrusted content reaches one, so `runTool` (which taints the turn) has nothing to do. Every real read, including the first one after saving, goes through the policy and `runTool`. `/vault` shows the result ("Signs in", "The password didn't sign in", "Couldn't check it just now"), and the saver gets a message.

### 8. Audit record

The activity log (`vault_activity`) has no foreign key to the login or its reads, so it outlives them. A login deleted any way other than Remove gets a "removed" entry with no actor: its child profile was removed, or the parent who alone could use it left. The member reference is dropped when the member is gone. Only codes and pseudonymous ids are kept, never a secret.

### 9. Why the sign-in check after saving stays outside `runTool` (Adarsh, 2026-10-18)

`runTool` exists so that a model's tool call with untrusted output marks its turn tainted. The sign-in check after saving has no model, no turn and no tool call: the vault service queues it when a parent saves a login on the portal, it reads nothing (§7), and nothing it sees reaches a model. Putting it through `runTool` would add a policy card for an action the parent just took with their own hands, and taint nothing. Every read that returns portal content, including the first one after saving, goes through the policy and `runTool`.

## Validation

- `pnpm e2e:vault` (`scripts/e2e/vault.sh`) runs the whole chain: its own Postgres container, the vault service, the toolhost, the real worker with local browser runners, the fake portal, the WhatsApp simulator, the gateway, and a production build of the portal. It covers:
  - saving a login through the CSP-protected form (a build without the vault origin in `form-action` fails it; checked 2026-10-18)
  - the sign-in check after saving
  - a Singpass check approved on the fake phone
  - a typed SMS code
  - a model read over MCP, through the policy and `runTool`, approved on the Approvals page
  - a password pasted into chat
  - a model read under a site grant, which runs at once and taints its turn
  - no saved password in any service's log
  - afterwards, every app column is scanned for each password and code

  It is not part of `pnpm check`. The e2e found a real race: while a Singpass page reloads itself, the runner could briefly see no check marker, decide the check was over, and fail. "No check" must now be seen twice, half a second apart, and a submitted form waits for its next page. On a slow machine both looks can still land on one slow reload (#16, a CI flake: the read failed as `error`, not `check_timeout`). So once a check has been shown, only being back on SLS ends the wait. A page with no check that isn't SLS is looked at again until the check's own deadline, unless it is the portal's login form or an error: then the portal gave up on the check, and the read fails at once as `login_failed` (`apps/browser/src/runner.ts`; the fake portal's `slowCheckReload` makes one reload blank for 10 s).
- **Live check on Boat (2026-10-18):** `BROWSER=boat pnpm e2e:vault` ran the full e2e against real Boat VMs from the dev-check copy of `otie-browser-v1`. The vault service and the fake MIMS/SLS were reached through trycloudflare.com tunnels. There were 5 VM starts: three sign-in checks after saving (one plain, one with Singpass approved on the fake phone, one with a typed SMS code), a model read approved on the Approvals page, and a read under a site grant. Both tests passed. Every VM was destroyed (0 sandboxes left), the tunnels were closed and the dev-check snapshot deleted. No live portal was touched.
- Tests:
  - the vault service scans every app column for a canary password
  - the runner drives real Chromium against the fake MIMS/SLS: sign-in, Singpass approval on the fake phone, a typed code, a wrong password, a check timeout, a page that echoes the password, and a third-party script that must be blocked
  - the worker's VM lifecycle and E1 messages run against a scripted provider
  - the policy and the "always" grant are covered in the tools tests
  - the gateway scrubs pastes before they are stored
- Revisit if reads are slow (VM boot over 30 s), if the per-read cost is not per-minute, or if the legal check rules out credential-based access (then: parent-driven sign-in only, or drop portals).

## References

- docs.boat.dev/machines.md (sizes and hourly prices, read 2026-10-18)
- ADR-0017, ADR-0018; `packages/vault/src/platforms.ts` (origins and what each platform covers)
