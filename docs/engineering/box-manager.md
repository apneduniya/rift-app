# Household boxes: runbook

> Status: **Draft** · 2026-10-17, sizing 2026-10-18 · Owner: Adarsh · Running, inspecting and moving the per-household agent boxes (ADR-0016 §1a, §6a, §8 as built).

Each household has one box: a machine running the box agent and the unmodified Claude Code and Codex CLIs. Every member who connects a plan signs in inside it, in their own folder. The box manager creates the box at the first sign-in, starts it as soon as a message arrives, and stops it once its warm window has passed (10, 2 or 1 minutes; [below](#warm-window-and-wake-on-the-first-message-adr-0027)). Each start picks a size (below). It never deletes a box on its own.

## Modes (`BOX_MODE`)

| Mode | Where boxes run | Use |
|---|---|---|
| `local` | One box agent process per household on this machine, ports `BOX_LOCAL_PORTS` (4910–4999), files in `.box-dev/boxes/<box id>/` | `pnpm dev:up` default |
| `shared` | The single box agent on :4900, on the developer's own sign-in (`RIFT_DEV_CLAUDE_CONFIG_DIR`) | Quick personal testing: set `BOX_MODE=shared` in `.dev/env.sh` |
| `boat` | One Boat sandbox per household | Staging and production (the only mode allowed with `RIFT_ENV=production`) |

The staging server (`rift-test-vm`) runs `boat` with `otie-box-v4`, as production will (Adarsh, 2026-10-24; `deploy/staging/README.md`, "On Boat, once"). There the worker hands boxes `TOOLHOST_MCP_URL=https://<STAGING_TOOLS_HOST>/mcp`, the only toolhost path Caddy serves publicly, and sends its own jobs to the internal toolhost (`TOOLHOST_JOBS_URL`). The tools host must be in the template's `/etc/rift/egress-hosts` (step 4 below), so staging uses `otie-box-v4-staging`: `otie-box-v4` plus that host and the firewall refresh below, not built yet (Boat billing, 2026-10-27; recipe and checks in the staging README, "On Boat, once", step 4). The firewall (`apps/box/deploy/boat/install-firewall.sh`, run by `bootstrap.sh`) resolves its hosts at boot (`rift-firewall`, which `rift-box` requires) and every 10 minutes (`rift-firewall-refresh`, from `rift-firewall.timer`). Each run swaps the whole chain in with one `iptables-restore` commit, and a host that stops resolving keeps its last addresses. In `otie-box-v4` and earlier the timer pointed at the boot unit, which stays active (`RemainAfterExit`), so it never re-ran: those boxes resolve only at boot.

In `local` mode the shared box on :4900 still runs. People whose household has no box (seeded simulator users Priya and Arjun, and the "Dev: I'm already connected" button) fall back to it, so the simulator flow works as before. Real sign-ups through `/start` get their own household box and sign in for real. Set `BOX_DEV_FALLBACK=0` to turn the fallback off.

Local boxes are not an isolation boundary: they run as your OS user. They do keep sign-ins apart. A new household's box starts signed out of Claude and Codex, even when you are signed in on this machine (checked on macOS, 2026-10-17).

## Settings (server-side only, never logged)

| Variable | Mode | What |
|---|---|---|
| `BOX_MODE` | all | `shared`, `local` or `boat`. Unset: `shared` if `BOX_AGENT_URL` is set, else `local` |
| `BOX_AGENT_URL`, `BOX_AGENT_TOKEN`, `BOX_WORKSPACE_ROOT` | shared (and the local fallback) | The single box agent |
| `BOX_LOCAL_ROOT`, `BOX_AGENT_ENTRY`, `BOX_LOCAL_PORTS` | local | Absolute box folder, absolute `apps/box/dist/main.js`, port range |
| `BOX_SECRET_DEV_KEY` | local, boat outside production | 64 hex characters; encrypts box secrets in Postgres |
| `BOX_SECRET_KMS_KEY_ID` | boat (required in production) | KMS key for box secret envelopes (`@rift/crypto`) |
| `BOAT_API_KEY` | boat | Boat service API key (`boat_…`). Give it the narrowest scopes that cover sandbox create, get, update, resume, stop, delete, files write, commands and host |
| `BOAT_TEMPLATE` | boat | Named snapshot of the box template: `otie-box-v4` (rebuilt 2026-10-20 from `launch` at `bef5404`; see below). `otie-box-v3` and `otie-box-v2` stay until every environment has switched |
| `BOAT_EGRESS_HOSTS` | boat | Comma-separated hosts besides the CLI providers that the template's box firewall allows (staging: the tools host). Used only to put that list back when a restore lost it (OT-056) |
| `BOX_MIN_CLASS`, `BOX_MAX_CLASS` | local, boat | Caps on the size class a start may pick (`small`, `standard`, `large`; defaults `small` and `standard`). Set both to `standard` to pin every box to 8 GB. `BOX_MAX_CLASS=large` once Boat is past its trial (the trial has no `large`) |
| `BOAT_LARGE_TYPE` | boat | What the `large` class runs on: `large` (default; 8 vCPU, 16 GB) or `xlarge` (16 vCPU, 32 GB; needs Boat's $100 plan) |
| `BOAT_MACHINE_TYPE` | boat | **Deprecated, testing only.** Pins every Boat box to one type (`small`, `default`, `large`, `xlarge`) and overrides dynamic sizing. Unset by default; remove after the Boat spike |
| `BOAT_ORG`, `BOAT_API_BASE` | boat | Optional: bill to an organization; API base (default `https://boat.dev/api/v1`) |
| `BOX_WARM_ACTIVE_MIN`, `BOX_WARM_QUIET_MIN`, `BOX_WARM_NIGHT_MIN` | local, boat | Warm window in minutes: the household's active hours or a conversation going on (default 10), its other daytime hours (2), and night (1). Each is at most 25, under Boat's 30-minute safety stop |
| `BOX_WARM_NIGHT_HOURS` | local, boat | Night in the household admin's local time, `from-to` (default `22-7`) |
| `BOX_MONTHLY_BUDGET_USD` | boat | The fleet cost cap for box compute in a calendar month (default `20`, the Boat plan's returned credit; `0` turns it off). [cost-model.md](cost-model.md) |
| `BOAT_STARTS_PER_DAY` | boat | The plan's daily start limit (default `200`, the $20 plan; `840` on $100). Near 80% of it, windows lengthen |
| `BOAT_POLL_MS` | boat | How often to read a sandbox's state while it comes up (default `500`, at least 250) |
| `BOX_WAKE_ON_MESSAGE` | gateway | `0` turns off waking the box on the first message |

Voice notes (ADR-0014 as built), read by the box agent:

| Variable | What |
|---|---|
| `WHISPER_MODEL` | The multilingual `small` model (`ggml-small.bin`). Unset or missing: every voice note answers `unavailable` (locally, a dev-only reply says how to set it up) |
| `WHISPER_FALLBACK_MODEL` | The `base` model, used instead when free memory is under 1.5 GB |
| `WHISPER_BIN`, `FFMPEG_BIN` | Default `whisper-cli` and `ffmpeg` on `PATH` |
| `WHISPER_THREADS` | Default: the box's vCPUs (2 on `small`, 4 on `standard`) |

The box image sets these (`/opt/whisper` in the Docker image, `/opt/rift/whisper` on Boat). The gateway reads the same `BOX_*` settings as the worker: it hands attachments to the household box, starting it if needed.

`scripts/dev/up.sh` adds the `local` settings to `.dev/env.sh` once. It never overwrites settings that are already there.

## Browser VM template (`otie-browser-v1`, ADR-0025)

School-portal reads run in throwaway VMs from their own template, never the household box. To build it (≈ 2 minutes; the bootstrap takes about 35 s):

1. Bundle the runner: `pnpm --filter "@rift/browser-runner..." build && pnpm --filter @rift/browser-runner deploy --prod --legacy /tmp/otie-browser`, remove `src` and the tests from it, then `COPYFILE_DISABLE=1 tar --no-xattrs -czf /tmp/otie-browser.tgz -C /tmp/otie-browser .` (≈ 5.3 MB; the script uploads it in parts).
2. `BOAT_API_KEY=… pnpm --filter @rift/school-sim exec tsx "$PWD/apps/browser/deploy/boat/build-template.ts" --name otie-browser-v1 --smoke`. This creates a `small` build sandbox, runs `apps/browser/deploy/boat/bootstrap.sh`, saves the named snapshot, deletes the sandbox, then deploys one VM from the template, checks the runner answers, checks that `rift` can't reach the internet, and deletes that VM too.
3. Set `BROWSER_MODE=boat` and `BROWSER_BOAT_TEMPLATE=otie-browser-v1` for the worker and the toolhost.
   Browsing for bookings (ADR-0033) uses the same template under its own switch: `BROWSE_MODE=boat` on the toolhost. It needs a template built from `launch` at or after the browse sessions (`otie-browser-v2`): the runner's `/browse` routes and the egress helper's `--web` mode. `--smoke` then also checks that `--web` reaches example.com but not 169.254.169.254 or 10.0.0.1, and that a session opens a real page.
4. Live check against the fake portal only: add `--devcheck otie-browser-devcheck` to step 2 (a copy that accepts fake-portal origins), run `BROWSER=boat BOAT_ENV_FILE=<path to .dev/env.sh> pnpm e2e:vault`, then delete `otie-browser-devcheck` (`DELETE /named-snapshots/otie-browser-devcheck`).

## Building the Boat template

Done this way on 2026-10-18 (REST API, no Boat CLI; `boat …` equivalents work too). It took about 5 minutes; the bootstrap itself ran in 49–98 s.

1. Bundle the box agent: `pnpm --filter "@rift/box..." build && pnpm --filter @rift/box deploy --prod --legacy /tmp/rift-box && COPYFILE_DISABLE=1 tar --no-xattrs -czf /tmp/rift-box.tgz -C /tmp/rift-box .` (1.3 MB; the `tar` flags keep macOS `._*` files out).
2. Create a `small` sandbox (v3 and v4 were built on `small`; `default` works too) with no account secrets and no monitoring: `POST /sandboxes {"type": "small", "ttlSeconds": 7200, "noEnv": true, "monitoring": false}` with an `Idempotency-Key`. A deploy from the template inherits `noEnv` from this sandbox ([`from`](https://boat.dev/openapi.yaml)).
3. Copy `/tmp/rift-box.tgz` and `apps/box/deploy/boat/bootstrap.sh` to `/tmp` in the sandbox: `PUT /sandboxes/{id}/files` with `encoding: base64` (5 MiB limit).
4. Optional: put the toolhost's hostname in `/etc/rift/egress-hosts` first. The firewall installer (`install-firewall.sh`, in the bundle; bootstrap runs it) keeps it and adds the provider hosts. Bootstrap runs it through `install-units.sh`, which also writes Claude Code's managed settings (Remote Control off, OT-059), Codex's system config, the isolation helper's config and sudoers rule, and the agent's unit; the provider sends the same script into a box whose restore lost them (OT-056), and into a new box whose template predates one of them.
5. Run the script detached, since it outlasts the 600 s limit on synchronous commands: `POST /sandboxes/{id}/commands {"command": "nohup bash -c 'bash /tmp/bootstrap.sh > /tmp/bs.log 2>&1; echo $? > /tmp/bs.rc' >/dev/null 2>&1 &"}`. Then poll `/tmp/bs.rc`.
6. Optional: check the agent. Install a throwaway token, `curl` `/health` on `127.0.0.1:4900`, then **remove it before saving**: `systemctl stop rift-box`, `rm /etc/rift/box.env`, `rm -rf /home/user/workspace/accounts`. Otherwise every box starts with that token. Since v3, any sign-in or turn call also creates members' Unix users (uids 70000–79999); run such checks on a box deployed from the template, not in the build sandbox.
7. Save the template: `POST /named-snapshots {"sandboxId": "<id>", "name": "otie-box-v<N>"}`, then poll `GET /named-snapshots/otie-box-v<N>` until `status` is `ready` (7–10 s). Saving an existing name replaces it; boxes already deployed keep their copy ([named snapshots](https://docs.boat.dev/snapshots/templates.md)). Set `BOAT_TEMPLATE`, then delete the build sandbox (`DELETE` with `X-Ascii-Confirm-Delete: <id>`). Templates are per account. A Boat trial refuses the save with `403 trial_saved_snapshots_not_allowed` until the first payment (2026-10-27), so build in a paid account.

Current template: **`otie-box-v4`**, rebuilt 2026-10-20 from `launch` at `bef5404`. It replaces the live run 2 build from 2026-10-18, which lacked the photo-permission fixes.
- **Contents:** the run 2 box fixes, including `8a72fcc` and `e226b7e` (the inbox group and the helper's setgid), and the Codex `usageLimitExceeded` mapping (`bef5404`). Claude Code 2.1.296, Codex 0.162.1.
- **Size:** 2.17 GB, built on `small`. Boat keeps the name's original `createdAt` when a save replaces it; check `sourceSandboxId` instead.
- **Paid account (2026-10-28):** rebuilt in the account on the $20 plan from `launch` at `9ff0d80`, with the same box agent (all three hashes below match), Claude Code 2.1.296 and Codex 0.162.1. 1.92 GB, build sandbox `bx_z6n5a9vj`. `otie-box-v4-staging` was saved from the same sandbox after the staging step (staging README, step 4). A box from `otie-box-v4-staging` passed every step 4 check: `/health` reported both pinned CLIs, the firewall units were active, the providers answered as `rift`, the tools host's `/mcp` answered `401`, and `example.com` was refused. Bundle uploads now go in 512 KiB parts with retries: on a phone hotspot, one 1.9 MB request was cut off.
- **Bundle hashes (SHA-256):**
  - `@rift/agent-driver/dist/codex/normalize.js`: `aa84cdac2902168a5be8385c09b6849d3f2370fac1b714fe0773e55376c3dc35`
  - `/opt/rift/bin/rift-userctl`: `4ac9a8bb9430be2d73b323f85392e6713d34d7998458d8340aa62452c7fdb5bc`
  - `dist/main.js`: `197d6d359a2ff1b5f0983cf04356bbc7c1c8208114f3daf4a80b47f1b36e91d7`
- **How it was built:** saved first under a temporary name, smoke-tested from that, then saved over `otie-box-v4`. This way a refused start can't leave an untested template. Results [below](#template-v4-rebuild-2026-10-20).
- **Earlier failure:** Boat's daily start limit (75 a day on the trial) blocked the first rebuild on 2026-10-18. The windows roll over 24 h and Boat shows no reset time; check `starts.day.remaining` in `GET /limits` (free) before building.

Bundle files built from a restored turbo cache can be 0600; bootstrap now makes `/opt/rift/box` readable.

Previous template: **`otie-box-v3`** (2026-10-18; 2.15 GB; built on `small`; box agent from `feat/box-member-users` at `9c83d78`, launch merged, Claude Code 2.1.296, Codex 0.162.1, whisper.cpp v1.9.5). It adds separate system users per member (ADR-0026): the root helper `rift-userctl`, its one sudoers rule, `jq`, `BOX_ISOLATION=users`, the members' uid range in the egress firewall and the unit hardening. `otie-box-v2` (2.14 GB) is kept until `BOAT_TEMPLATE` is switched everywhere; delete it then.

Existing boxes keep their old image. To move a household to a new template, run the re-fork step from ADR-0016 §6a (not built yet).

**The box agent updates in place (ADR-0037).** Each deploy builds the agent bundle once (`apps/box/deploy/bundle.Dockerfile`, deterministic: two builds of one commit have the same SHA-256) into `/opt/otie/box-agent/<tag>.tgz`. The worker and gateway mount it as `BOX_AGENT_BUNDLE`. On every create and wake, the provider compares `/opt/rift/box/VERSION` with the bundle's hash. If they differ, it uploads the bundle in 3 MiB parts and runs `install-agent.sh` as root under the units lock (each installer is uploaded under a random `/tmp` name, checked to still be `user`'s own regular file, copied to root-only `/var/lib/rift-scripts/` and run from there, never from `/tmp`): hash check, swap (the old one kept as `/opt/rift/box.prev`), `install-units.sh` from the new bundle, restart, and rollback on failure. It runs only after this process's own resume, including its fallback resume at the current size (a box another process already woke, Boat's 409, is left alone), and before the box is handed out. The installer waits up to a minute for the running agent's `/metrics` to show no turn, transcription or sign-in, then stops the agent at once, so nothing new is admitted while the units are rewritten. A process whose own resume got Boat's 409 never updates. Instead it waits while another process's update is under way (each updater's own `/tmp/rift-agent-updating.<random>`, ignored after 4 minutes), and once none is, checks the agent's tree is whole and recovers it if not, at most two minutes, then takes the units lock shared, so it isn't handed an agent about to be stopped; if the lock is still held after that, the wake fails instead. `VERSION` is written only once the new agent listens after its restart. On a new box, or one that lost its token, the installer leaves `VERSION.pending`. Once the token helper has started the agent, the provider runs `install-agent.sh --promote`, which waits for the agent to listen and writes `VERSION`, or puts `box.prev` back (`box_agent_update_failed`, step `start`). The installer checks the agent is idle and stops it before moving any file, and a new tree carries `.unproven` until its agent has listened. So an install cut short at any point is retried on the next wake, and `box.prev` is never an unproven tree. A failed upload removes the update mark, so no one else waits on it. A process with no bundle (the portal) still waits on another's mark on a 409 wake. The system-file check every wake runs also checks the agent's tree is whole (it runs under the units lock, so never mid-install). An update cut short after it stopped the agent fails that check, and the repair first runs `install-agent.sh --recover`, which puts the last proven agent back and starts it. Still busy: the update is postponed to the next wake (exit 6). Logs: `box_agent_updated`, or `box_agent_update_failed` (`to`, `step`). On failure the box runs its previous agent. CLIs and the OS still need a template (or the re-fork).

### Template renewal before launch (Adarsh, 2026-10-22)

Recorded from the recommendation after live run 3 (2026-10-21), which Adarsh accepted: switch dev to the new template now, and build the move for existing households before launch. Docs only; nothing about the infrastructure changes here.

- **Dev:** done. `BOAT_TEMPLATE=otie-box-v4` since 2026-10-21. Dev households made before that stay on `otie-box-v3`; they are test data, so they are not moved.
- **Until the re-fork exists:** a template change reaches only households created after it. Don't change `BOAT_TEMPLATE` in an environment with real households unless it is acceptable for the existing ones to stay on their old image. Never delete a template any live box was made from.
- **What "renewal" is:** ADR-0016 §6a's re-fork. The box manager makes a new box from the current `BOAT_TEMPLATE`, carries over only the workspace folder, swaps the household's box row to it, and deletes the old box. Sign-ins live outside the workspace folder. How members keep or redo their AI plan sign-in across a re-fork is decided when it is built (the `missing` branch today loses every sign-in).
- **Before launch it must be built and checked:** the re-fork itself, recording which template each box was made from, and a live renewal check that moves a household from `otie-box-v3` to `otie-box-v4` on Boat with fictional data. The check passes only if the workspace survives, nothing of the old box is left (sign-ins included, as run 3's snapshot finding requires), and every member can use Otie afterwards. It is in run 3's results table as the failed row "Template renewal".
- **The first real households start on the newest template.** Create production households only after `BOAT_TEMPLATE` points at the release template, so that no real household needs a renewal before the re-fork ships.

## Operating

- **Look up a box:** `select id, household_id, driver, external_id, status, endpoint, last_used_at from app.boxes where household_id = …` (as the migration role; the app role has no access). Never select `secret_envelope` into logs or tickets.
- **Stop a box now:** set `last_used_at` to more than 25 minutes ago (the longest window). The next `box-sweep` (every minute) stops it. Stopping keeps everyone's sign-ins.
- **A closed family's box** (ADR-0021 as built) is deleted by the sweep without waking it; a running one waits until its agent reports nothing running. Find stuck ones: `select id, driver, status, destroy_requested_at, destroy_attempts, destroy_last_attempt_at, destroy_error from app.boxes where destroy_requested_at is not null and status <> 'destroyed'`. Each failure also logs a `box_destroy_failed` JSON line (attempts, error code). Retries back off to once an hour and never stop; to retry now, set `destroy_last_attempt_at` to null. Done shows as `status = 'destroyed'` and an audit event `box.destroyed`.
- **Delete a box:** only on account deletion or on a support request. Use `BoxManager.destroy(boxId)`. It refuses while any member has a plan sign-in, unless forced. Deleting signs everyone in that household out and removes their CLI history; Rift's own data stays in Postgres.
- **Local boxes:** `scripts/dev/down.sh` stops them. To start over, `rm -rf .box-dev/boxes` and delete the `app.boxes` rows.
- **Cold start:** a turn for a stopped box waits for the start, up to 90 s. Measured locally: 0.15–0.5 s. On Boat, a full resume took 7–13 s to the first `/health` 200 through the route, median 9.4 s (one outlier at 25 s). A box still stopping is taken back in 1.3–1.8 s ([wake latency](#wake-latency-2026-10-18-fast-wake)).
- **Stopped too long:** Boat deletes a stopped sandbox's disk after 14 days. The sweep wakes signed-in boxes after 12 days, at most 2 per sweep. Each wake counts as a Boat start (12/min, 60/h, 200/day on the $20 plan).

## Warm window and wake on the first message (ADR-0027)

- **Wake on the first message.** The gateway starts the sender's box as the message arrives, before storing or gating it (`apps/gateway/src/wake.ts`). It skips:
  - strangers, people without a plan, and people still setting up;
  - reactions, edits and deletes;
  - messages not addressed to Otie;
  - the `page` and summary shortcuts.

  One wake per sender per 30 s. A failed wake logs `box wake: <error name>` and nothing else; the turn then starts the box as before.
- **Warm window.** After its last use, a box stays awake for:
  - 10 minutes in the hours its household uses Otie (3+ turns in that hour or the next over 14 days), during a conversation (2+ turns in 20 minutes), or for a household with under 10 turns of history by day;
  - 2 minutes in its other daytime hours;
  - 1 minute at night (22:00–07:00 in the admin's time zone).
- **Fleet rules.** The sweep meters this month's box spend from `app.box_starts` (`stopped_at`) at the provider's prices:
  - spending ahead of `BOX_MONTHLY_BUDGET_USD` pro rata (10% slack): windows of at most 2 minutes;
  - at or over the budget: 1 minute;
  - 80% of `BOAT_STARTS_PER_DAY` used in the last 24 h: at least 10 minutes, unless over budget.
- **Why a box stopped:** each stop logs a `box_stop` JSON line with `idleMs`, the window `ms` and its `reason`: `active_hours`, `conversation`, `new_household`, `quiet`, `night`, `start_pressure`, `over_pace` or `over_budget`.
- **This month's spend and awake hours:**
  ```sql
  select size_class,
         sum(extract(epoch from coalesce(stopped_at, now()) - started_at)) / 3600 as hours
  from app.box_starts
  where started_at >= date_trunc('month', now())
  group by 1;
  ```
  Run it as the migration role. `box_fleet_usage` counts a run left open by a crash as at most 30 minutes.
- **Two starts, one run:** when the gateway's wake and the worker's turn both resume a box, the second start within a minute adds no row to `box_starts`.
- **Works with separate users per member (ADR-0026).** Wake and the warm window only start and stop the machine. Who runs a turn inside the box is unchanged. The sweep first removes pending sign-ins of people who left and deletes closed families' boxes, then applies the windows.

## Box sizes (ADR-0016 dynamic sizing, 2026-10-18)

Every start picks a size class: `small` (Boat `small`, 2 vCPU / 4 GB, $0.018/h), `standard` (Boat `default`, 4 / 8 GB, $0.036/h) or `large` (Boat `large`, 8 / 16 GB, $0.072/h). The class comes from:
- what the caller is about to do (`forTurn(user, provider, { needs, work })`);
- what the household has pending: voice notes, routines due in 15 minutes, turns in flight, members signed in;
- how the last run went: peak memory and OOM kills, from the box agent's `GET /metrics`.

Plain chat starts `small`. A voice note or a long job starts `standard`. A run whose peak passed about 2.4 GB (60% of `small`) also makes the next start `standard`. `large` is only for an explicit `needs: large`, or for OOM kills at `standard` two runs in a row. Local boxes ignore the class.

- **Why a box has its size:** `select size_class, reason, resize, started_at from app.box_starts where box_id = … order by started_at desc limit 20` (as the migration role). The worker and gateway also log each start as a `box_start` JSON line, and each refused resize as `box_resize_skipped` (`busy`, `rate_limited`, `no_metrics`).
- **Last run's memory:** `select usage_class, usage_peak_bytes, usage_oom_kills, usage_oom_streak, usage_at from app.boxes where id = …`.
- **Cost by class:** `select size_class, count(*) from app.box_starts where started_at > now() - interval '7 days' group by 1`. This counts starts, not hours. Boat's usage page has the hours.
- **Resizing a running box:** this happens only for an explicit `needs` above its class. It needs the box idle (no turn, voice note or sign-in in flight) and no other resize of that box in the last 10 minutes. The manager then stops the box and resumes it at the new class, a cold start of a few seconds. Otherwise the job runs at the current size. A box is never shrunk while running; it shrinks at its next start after the idle stop.
- **Boat refused the size:** shrinking to `small` (12 GB disk) fails with `type_too_small` when the workspace is bigger. `xlarge` without the $100 plan fails too. The box then resumes at its current size, and the start is recorded with reason `provider_kept`.
- **Old template, no metrics:** `/metrics` exists only in box images from `otie-box-v2` on. Boxes on an older Boat template size only from the caller's hint and the household's pending work. They keep no usage history, and they are never resized while running (`no_metrics`). Rebuild the template (above) to get it.
- **Pin a size** (for example while measuring): set `BOX_MIN_CLASS` and `BOX_MAX_CLASS` to the same class. `BOAT_MACHINE_TYPE` still works for testing, but it is deprecated.
- **For long jobs (profile scan, school extraction):** start the box with `{ work: "long_job" }`, or set `box: { work: "long_job", needs: "standard" }` on the opened turn. Use `needs: "large"` only for jobs known to be heavy.

## Voice notes, photos and PDFs (ADR-0014 as built)

- **Where files go:** the gateway uploads each attachment of a known user's message to Otie into the turn folder's inbox in the household box: `members/<user id>/inbox/<message id>.<ext>`, or `groups/<group id>/inbox/…` for a group mention. Postgres keeps only the state and that path (`messages.media`). The box agent deletes inbox files 30 days after they arrived (ADR-0014 §5), when it starts and then daily, and logs an `inbox_sweep` line of counts. It never follows symlinks and touches nothing outside the inboxes.
- **Set up transcription locally:** `scripts/dev/whisper.sh` (downloads `ggml-small.bin`, 466 MiB, and checks its SHA-256; `scripts/dev/whisper.sh base` for the fallback) and `brew install whisper-cpp ffmpeg`. `scripts/dev/up.sh` then adds `WHISPER_MODEL` to `.dev/env.sh`; box agents started after that pick it up (local boxes inherit it). Without it, a voice note gets the dev-only "(dev) Voice notes aren't set up on this machine" reply.
- **Try it in the simulator:** in http://localhost:4800 click the microphone, speak, then click stop to send a voice note (it arrives as `audio/webm`), or attach a photo or PDF. Typing shows while the note is transcribed; the turn sees `[voice note, 0:12] <what you said>`.
- **One at a time:** each box transcribes one note at a time (a queue of up to 20), one `whisper-cli` process per note, so memory stays at one model.
- **Measured on an M2 Mac (CPU only, 4 threads, `small`, 2026-10-17, synthetic clips):** a 64 s note took 25.6 s (about 0.4× real time); short notes cost 9–16 s each, because Whisper always works on a 30-second window; peak memory 0.79–1.04 GB. All five scope languages were detected correctly (en, zh, ms, hi, ta). With Metal (the Mac default) the same short notes take 2–4 s. On Boat `default`, a 60 s note takes 7–11 s (spike results below).
- **Delete a family's files:** they live in the box workspace; destroying the box (above) removes them.

## Spike checklist (Boat, needs the account)

Status after the first spike: see [Spike results 2026-10-18](#spike-results-2026-10-18). Done: 1 and 3 (through the box manager since `otie-box-v2`, e2e below), 2, 4 (with a test stream), 6 (resume only), 8, 10 (with a test stream). Partly done: 7 (signed out only), 9 (1-minute and 20-second notes only, no turn running at the same time), 12 (see the item). Open: 5, 11, the 10-minute note, and the Singapore ↔ EU round trip.

1. Bootstrap a template and create a box through the manager.
2. Confirm the `rift` user can reach `/home/user/workspace`.
3. Confirm `/health` answers through the hosted route, with and without the `Authorization` header (the agent also accepts `X-Rift-Box-Token`).
4. Stream a 3-minute `/turn` through the route.
5. Run Claude and Codex sign-in for two members of one household and confirm each sees only their own.
6. Measure resume → `/health`, and Singapore ↔ EU round trips.
7. Confirm the egress allowlist blocks everything else and Boat health stays `ok`.
8. Confirm monitoring off keeps no command history.
9. Time `whisper-cli` (`small`) on a 1-minute and a 10-minute synthetic note on the `default` machine (4 threads) and on `small` (2 threads), with a turn running at the same time. Read peak memory from `GET /metrics` and check it stays under 8 GB, and whether `small` falls back to the `base` model.
10. Stream a 10-minute `/media/transcribe` (keep-alive lines every 15 s) through the hosted route.
11. Upload a 20 MB PDF through the hosted route.
12. Dynamic sizing: resizing on resume works both ways, and the box manager sizes Boat boxes as designed (e2e below). `/proc/pressure/memory` and `oom_kill` in `/proc/vmstat` exist in a Boat guest. Still open: whether a shrink of a full workspace comes back as `type_too_small` with 409 or 400; one Claude Code turn's peak memory, to check the 60% threshold.

## Spike results 2026-10-18

Run on a Boat trial account (2 sandboxes at once, auto-stop at most 2 h, no `large`) with the REST API. Every box was a `default` machine: AMD Ryzen 9 9950X, 4 vCPU, 7.9 GB visible, `machineProvider: baremetal`, Ubuntu 24.04.4, kernel 6.8. Its public address was IPv6 in OVH's range, and DNS showed snapshot storage at OVH `eu-west-par`. Only synthetic data was used. Nobody signed in to Claude or OpenAI and no model turn ran, so sign-in, turns and two-member isolation (checklist 5) are still open. All timings were taken from a developer machine outside Boat, polling every 0.25–0.5 s.

**Template**

| What | Result |
|---|---|
| `bootstrap.sh` | 49 s (first build), 57 s (rebuild), exit 0. Boat's image already has `cmake`, `gcc`, `make` and `git`, so the script removes no build tools |
| Named snapshot save | 7–10 s to `ready` |
| Template size | 2.14 GB (`sizeBytes`). `/opt/rift` is 1.5 GB: Node 205 MB, CLIs 678 MB, whisper.cpp and models 610 MB, box agent 9.5 MB. Root disk went from 20 to 22 GB used (69 GB disk) |
| Create from the template, timed from the create call (the driver's `create` path) | The call returns in 3.7 s; `ready` at 4.3 s; token installed (file write plus root helper) at 13.7 s; first route `/health` 200 at 18.5 s; `hydrated` at 23.6 s. `/health` still answered 200 after hydration and after a stop/resume (11.7 s) |
| Pinned versions in the box | `/health`: Claude Code 2.1.296 and Codex 0.162.1, `versionMatches: true` |
| Claude Code install | npm 11 warns that `allow-scripts` skipped the postinstall. The native binary is still installed (`bin/claude.exe` is the linux-x64 ELF), so nothing needs to change |

**Bugs found and fixed in `bootstrap.sh`**
- **`/home/user` comes back as `0750` on a deploy from the template**, so `rift` can't reach the workspace and every agent request answers `500`. Bootstrap's `chmod o+x` is not kept. The fix: `ExecStartPre=+/usr/bin/chmod o+x /home/user` in `rift-box.service`. Checked on two fresh deploys of the fixed template, including after full hydration, and on 9 resumes.
- `rift-install-token` now runs `systemctl daemon-reload` first. After a deploy, systemd loads the units before Boat restores `/etc` and warns that the unit changed on disk.
- Runbook step 4: the script only wrote the provider hosts when `/etc/rift/egress-hosts` was missing, so adding the toolhost first dropped all of them. It now merges.

**Hosted route** ([public URLs](https://docs.boat.dev/hosting.md))

| What | Result |
|---|---|
| No credentials | `403 Access denied` from Boat |
| `Cookie: _port_auth=<route token>` | Passes. The request reaches the agent with `Authorization` and `X-Rift-Box-Token` unchanged, and a `POST` body intact |
| `?_token=<route token>` on the URL | `302` to the same path without the token, plus `Set-Cookie`. Node `fetch` follows it without the cookie and gets `403`, for GET and POST alike. **The box manager does this today (driver bug 1 below)** |
| `Authorization: Bearer <route token>` | `403`. Boat accepts the route token only as the cookie or the query |
| Headers the app sees | Boat adds `via` and `x-forwarded-for`/`-host`/`-proto`, and forwards the `_port_auth` cookie to the app |
| Streamed response, a line every 15 s | Ran the full 600 s |
| Streamed response, silent | 200 s, 330 s and **900 s** with no bytes all completed. 900 s is the longest turn `wallClockMs` allows. A test server stood in for `/turn` and `/media/transcribe` |
| Between `ready` and the agent listening | `502 upstream unavailable` for about 5 s. The manager's `waitHealthy` covers it |

**Wake (stop → resume)**, 5 samples on one box:

| # | stop → `archived` | resume call | resume → `ready` | resume → first route `/health` 200 |
|---|---|---|---|---|
| 1 | 32.1 s | 4.4 s | 7.4 s | 13.8 s |
| 2 | 29.4 s | 3.2 s | 3.8 s | 9.5 s |
| 3 | 5.5 s | 2.5 s | 3.6 s | 9.0 s |
| 4 | 5.5 s | 1.4 s | 2.0 s | 7.0 s |
| 5 | 7.3 s | 1.1 s | 2.2 s | 7.4 s |

Median 9.0 s to a working agent. Four more resumes (two size changes, one before a Whisper run, one on a fresh deploy) took 7.3–12.2 s. `rift-firewall` and `rift-box` came back by themselves every time. Resume with `ttlSeconds` moves `archiveAfter` to resume time + ttl, as the driver expects.

**Size change on resume:** works. On a stopped (`archived`) box, call `POST /sandboxes/{id}/resume` with `{"type": "small", "ttlSeconds": 7200}`. The box came back as `small` (the API reports the type), and a later resume with `"type": "default"` moved it back. On a running box the same call answers `409 sandbox_running_stop_first` and nothing changes. `large` could not be tried on the trial ([change size](https://docs.boat.dev/machines/change-size.md)).

**Egress (guest firewall, `rift` user)**
- Each boot restores 26 IPv4 and 26 IPv6 allow rules.
- As `rift`: `api.anthropic.com` is reachable; `example.com` and `github.com` are refused.
- `user` is not affected: Boat's commands, file API and routes kept working with the rules in place.
- Hosts the CLIs looked up while signed out:
  - `claude --version`, `codex --version`, `codex login status`: none.
  - `claude auth status`: `api.anthropic.com`.
  - `codex app-server` start: `github.com`, which was refused. This was Codex's curated plugin sync (`features.plugins`, on by default): it left `.tmp/plugins.sync.lock` and `.tmp/git-*` in `CODEX_HOME`. Turned off since `otie-box-v2` (below).
  - The `boat.dev` and OVH S3 lookups are Boat's own restore, not `rift`.
- Sign-in and turn hosts are still unverified.

**Whisper `small` on Boat `default`** (60 s synthetic English clip, 4 threads, as `rift`):
- 9.9, 10.3 and 10.2 s (about 0.17× real time), peak RSS 819 MB.
- On another box right after a resume: 10.6 s for the first run, then 7.4 s.
- `base`: 3.8 s, 341 MB.
- Transcripts were correct.

**RAM**
- Boat's own services use 1.0–1.25 GB; about 6.7 GB stays available.
- Box agent idle: 72–82 MB RSS.
- Peaks: `claude --version` 38 MB, `claude auth status` 157 MB, `codex --version` 49 MB.
- `codex app-server` idle, signed out: 49 MB Node launcher plus 88 MB native.
- The CLIs during a turn are not measured (that needs a sign-in).

**Other**
- `429 IP_RATE_LIMIT_EXCEEDED` came back once while we polled at about 2 requests/s, and cleared within a minute. The cause is unclear.
- Monitoring off (checklist 8): `GET /sandboxes/{id}/command-history` answers `409 monitoring_off`.
- Cost: 2,549 s of `default` time billed (about $0.03). The template uses 1 of the 10 free named snapshots. All spike sandboxes were deleted, confirmed with `GET /sandboxes` across all states.

**Template v2 and end-to-end through the box manager (2026-10-18)**

Trial account, synthetic data only, nobody signed in, no model turns. The box manager, `DbBoxStore` and the Boat provider ran against a scratch database, with `BOAT_TEMPLATE=otie-box-v2` and the default caps (`small`–`standard`).

- **Build:** `bootstrap.sh` ran in 98 s; the named snapshot was `ready` about 2 s after the save call; 2.14 GB. The build sandbox billed 257 s of `default`.
- **Codex plugins off:** `/etc/codex/config.toml` (Codex's system config layer) sets `features.plugins = false` and `remote_plugin = false`. In the build sandbox, as `rift` with an empty `CODEX_HOME`, an `app-server` start then created no `.tmp/plugins.sync.lock` and hit the firewall's REJECT rule 0 times. A control run with `-c features.plugins=true` created the lock and was refused 4 times over IPv4 and 4 over IPv6. The sync is gated on `features.plugins` in Codex's source (`codex-rs/core-plugins`, `rust-v0.162.1`).
- **Kernel files for `/metrics`:** kernel 6.8. `/proc/pressure/memory` exists, and `/metrics` reported `peakPressure` 0.18–0.86 just after boot. `/proc/vmstat` has `oom_kill` (0).

The sequence, each start's class and reason from `app.box_starts`:

| Step | Call | Took | Start recorded | `/metrics` `totalBytes` |
|---|---|---|---|---|
| 1 | `forSignIn` creates the box from the template | 12.2 s to `/health` 200 through the route (cookie token) | `small`, `chat` | 4.11 GB |
| 2 | `forTurn(…, { work: "transcription" })` on the running box | 1.1 s | none (a warm box is not resized for a voice note) | n/a |
| 3 | `sweep()` after backdating `last_used_at` | 1.3 s; usage saved: peak 1.39 GB at `small` | n/a | n/a |
| 4 | `forTurn(…, { work: "transcription" })`, cold | 16.3 s (waits for `archived`, resumes as `default`) | `standard`, `transcription` | 8.33 GB |
| 5 | `sweep()`, then plain `forTurn(…, { work: "chat" })`, cold | 15.7 s | `small`, `chat` | 4.11 GB |

- Step 4: `uploadToBox` of a 61 KB, 20 s synthetic Opus note took 1.3 s, and a 2 KB JPEG was accepted too. `transcribeInBox` took 8.8 s on `standard` (4 threads, `small` model), and the transcript was correct. The machine-wide peak during that run was 1.93 GB (sampled every 5 s, so short spikes can be missed). That is under the 2.4 GB threshold (60% of `small`), so step 5 went back to `small`.
- Idle on a fresh box: 1.39 GB used of 4.11 GB on `small` and 1.51 GB of 8.33 GB on `standard`.
- `destroy(…, { force: true })` deleted the sandbox in 0.4 s. A list across all states then showed no sandboxes.
- Cost: build 257 s of `default` ($0.0026), e2e box 34 billable seconds ($0.0003). About $0.003 in all.

**CLI caches in the box:** nothing beyond the inboxes is deleted by Otie. With plugins off, Codex keeps no plugin checkout. Claude Code has its own `cleanupPeriodDays` setting for old session transcripts; it was not checked on 2.1.296. Codex's `sessions/` in each `CODEX_HOME` holds what a resumed turn needs, so it stays. Codex's SQLite state and log files there are not swept either, until there is a measured reason to bound them.

**Driver bugs (fixed on `feat/box-sizing`, 2026-10-18)**
1. **Route token.** `BoatBoxProvider.endpoint()` put `_token` in `BoxAccess.query`, and `boxUrl()` added it to every request. Boat answered with a redirect, and `fetch` ended at `403`, so no Boat box was reachable. Fixed: the route token now goes as a header, `Cookie: _port_auth=<token>`. `BoxAccess.headers` is stored encrypted with the box secrets and merged in by `boxHeaders()`. Boxes saved with the old `query` are migrated on their next start.
2. `BoatBoxProvider.create` fell back to `machineType ?? "small"`. Fixed: the size class decides the type, and a create without a class is refused (dynamic sizing, ADR-0016).

**Template v3 and live member isolation (2026-10-18)**

Trial account, fictional members and tokens, nobody signed in, no model turns. A leftover build sandbox from an earlier attempt (`default`, archived) was deleted first.

- **Build:** `bootstrap.sh` on a `small` sandbox ran in under 2 minutes, exit 0. The named snapshot was `ready` within seconds (2.15 GB). It was built three times under the same name, each replacing the last: after `launch` (leaving a family) was merged, and after the Claude token margin went to 20 minutes. The results below are from the last build.
- **Live box:** deployed from `otie-box-v3` (`small`, Ubuntu 24.04.4, kernel 6.8). A throwaway agent token was installed, and the agent logged `isolation: users`. Two fictional members took part: a parent A with fake Claude and Codex sign-ins (fictional tokens, the Codex one JWT-shaped), and a child B with none. There was also a chat group G. Codex's own sandbox (`codex sandbox -- <command>`), started through the helper as a turn's Codex is, did the reads.

| Check (37, all passed) | Result |
|---|---|
| Sign-in status through the agent creates A's and B's users from the members' range, each owning a 0700 sign-in folder | ok |
| Member folders are `rift:<member>` 2770 | ok |
| `plan-status`: A's Claude `fresh`, B (never signed in) `missing` | ok |
| B's turn on A's plan: real Claude 2.1.296 reports signed in on the handed-over token; B's own Claude is signed out; no Claude sign-in file in B's plan folder | ok |
| Codex sandbox engaged under the helper: reads B's folder, refuses a write B's user could make | ok |
| B on A's plan cannot read A's folder, A's Claude or Codex sign-in, A's transcripts, the group's folder, or list the members | ok |
| B's Codex copy holds A's access token and an empty refresh token; A's refresh token is nowhere under B's folders | ok |
| A's own turn cannot read B's folder or B's shared-plan transcripts, and reads A's own folder | ok |
| A group turn runs as the group's user, reads the group's folder, and cannot read A's or B's folder or A's sign-in | ok |
| The agent (`rift`) cannot read A's sign-in, B's copy of A's token, or a running turn's environment; its only sudo is the helper | ok |
| Members' uids (70000–79999) are under the egress firewall | ok |
| Leaving the family through the agent (`POST /accounts/remove` for A) deletes A's sign-in, folder, user, and B's copy of A's plan | ok |

- **Real CLIs accept the sign-in shapes the helper reads.** Fictional files in each CLI's real layout: Claude's `.credentials.json` and Codex's `auth.json`, with a JWT-shaped `id_token` carrying Codex's plan claims and a nanosecond `last_refresh` as Codex writes it.
  - Through the agent, A's own Claude reported `{"signedIn":true,"planType":"max"}`.
  - `plan-status` was `fresh` for both CLIs.
  - B on A's plan: Claude reported signed in (`authMethod` `oauth_token`, first party).
  - B on A's plan: `codex login status` reported "Logged in using ChatGPT" on the copy with an empty refresh token. B's own Codex reported not logged in.
  - A's own Codex `account/read` got as far as OpenAI, which refused the fictional token (`401`). So Codex parsed the file, and the member's uid reached the allowlisted host through the firewall.
- The same box then ran the Docker scenario (`apps/box/test/isolation/scenario.sh`, fake CLIs): 77 of 77 checks passed on Boat's kernel.
- Not covered: a real model turn on a shared plan, and a real token refresh by either CLI (both need a real sign-in).
- Cost: three builds (150, 114 and 225 s) and three test boxes (137, 21 and 83 s), all `small`: 730 s, about $0.004. The template uses 2 of the 10 free named snapshots. All six sandboxes were deleted.

## Wake latency 2026-10-18 (fast wake)

Trial account, `otie-box-v2`, `small`, signed out, synthetic data only, measured from a developer machine in Singapore through `BoxManager.forTurn` with the real Boat provider and an in-memory store. Each figure runs from `forTurn` to the agent's first `/health` 200 through the route. Each cycle: an idle-stop sweep, then a wait for `archived` (or none, for "stopping"), then a cold `forTurn`.

| Run | Code | Samples (s) | Median |
|---|---|---|---|
| Before | `launch` at the branch point: resume with `type` waits for `archived`, health back-off up to 2 s, keep-alive PATCH awaited | 11.2, 9.8, 10.0, 25.0, 9.9 | 10.0 s |
| After, full resume | No `type` when the class is unchanged, 500 ms state and health polls, keep-alive not awaited | 9.4, 7.2, 8.1, 12.6, 10.9 | 9.4 s |
| After, box still stopping | A message right after the idle stop: Boat takes back the same machine | 6.3, 1.8, 1.3 | 1.8 s |

- **Where a full resume goes:**
  - Resume call 0.6–1.9 s;
  - `ready` at 1.8–3.7 s;
  - the route lookup (`POST /host`) 0.3–1.1 s;
  - then **5–8 s of guest boot before the agent listens**. Boat restores `/etc`, `/opt` and the rest before systemd starts `rift-box`.
- **Boat's hydration playbook in the template** (ADR-0027 follow-up) is the next lever.
- **The route URL was the same after every resume** (13 of 13), so a later change could skip `POST /host` on a resume. Not done: Boat does not document it as stable.
- **The 25 s outlier:** `ready` took 3.7 s, then the agent took 18 s to listen. Possibly a fallback host. Not checked: `machineProvider` was not read on that cycle.
- **Wake on the first message** takes whatever overlaps with the gateway, the queue and prompt assembly off this figure: under a second with an idle queue, more when the turn queue is busy. **Not measured end to end** with a real WhatsApp message and a model turn.
- **Cost:** about 0.5 `small` box-hours and ~20 starts (≈ $0.01), including one run that the stale-wake path kept awake for ~17 minutes. Every sandbox these runs created was deleted, confirmed with `GET /sandboxes`.

## Live run 2 (2026-10-18)

The second live run: the real product path on one Boat box from `otie-box-v4`, with fictional people (the Lim family), fake apps (`RIFT_DEV_FAKE_APPS=1`), the WhatsApp simulator, and school-portal reads on throwaway Boat browser VMs from a temporary `otie-browser-devcheck` copy (fake portal only, deleted after). Codex ran on a developer's ChatGPT plan, handed over as the access token only (refresh token emptied, installed by script). The toolhost, the vault service and the fake portal were reached through trycloudflare tunnels; the toolhost's host was added to the box's `/etc/rift/egress-hosts` by script. 25 chat scenarios ran on Codex; results, quotes and the video are in the run report.

| What | Result |
|---|---|
| Profile scan in the box (run 1's two Codex bugs) | worked: ready 95 s after connecting |
| First reply on Boat | 9.4 s; typical replies 7–20 s, tool-heavy ones up to 35 s |
| Wake after an idle stop (resumed `standard` → `small`) | 35.5 s from the message to the reply |
| School-portal reads on Boat browser VMs | 4 VMs, 14–17 s each, all deleted; Singpass on the fake phone each time |
| Voice note (5 s, synthetic) | transcribed in the box, answered in 23.7 s |
| Real Claude connect flow | started three times through the portal (link shown in 3–4 s each time); nobody signed in within 20 minutes, so no Claude turn ran |
| Spend | about $0.08 of Boat time; 15 starts by this run |

**Bugs found and fixed** (all on `test/live-run-2`, each with a test):
1. **Every resumed Codex turn hung for 3 minutes** (`25b74ee`). After `thread/resume`, Codex 0.162.1 sends the previous turn's token usage with the old `turnId`; the driver took it as its own turn and ignored the real `turn/completed` until the wall clock ran out. The person got the answer, then "something went wrong", and their next message waited. Verified live after the fix: resumed turns complete in 7–13 s.
2. A turn that answered and then failed also got "Sorry, something went wrong" (`6e59070`).
3. A message deleted while its turn ran got the no-reply fallback (`befe34c`).
4. **Sharing choices were dropped** for accounts with no known address (`7f76a16`, `e8c81a6`): the portal sent the stand-in label ("Gmail account 1a2b"), and both the sharing update and Family Week's share check matched only addresses. So school mail was never read and every handover was refused as "a private busy block".
5. **School mail runs answered 500 on Boat** (`0572529`): their folder `members/school-mail-<id>` is not a UUID, which the isolation helper refuses. It is now a UUID derived from the parent.
6. **The model's "Mira" did not find "Mira Lim"'s login** (`05e5f42`), so Otie told the parent to add a login already in the Vault.
7. An open card asked about again was neither shown again (the turn ended with no reply) nor reissued with "Always for this site" once the session was clean (`f44cd2f`).
8. **A one-time code with words around it was not hidden** ("the code they sent me is 482913"), and a card number got the school-login Vault reply (`29fcfa7`).
9. **Photos were unreadable by the member's CLI** (`8a72fcc`, `e226b7e`): after the profile scan's resize resume, the helper's `fix_dir` chowned the member folder (which clears setgid) and then skipped the chmod because it compared the mode read before the chown; the inbox and its files were then made `rift:rift`. Hot-patched into the run's box; in the template since the [v4 rebuild](#template-v4-rebuild-2026-10-20).
10. A child asking about his football training got a "connect your calendar" link instead of the family's week (`c7cbd26`).

**Still open (findings, not fixed):**
- No tool sends a WhatsApp message to another family member; "text Daniel" is answered honestly with a draft. Handovers reach the other parent. (A product decision.)
- The fixture calendar's one-off events move by a day at Singapore midnight (dev only).

**Fixed after the run** (on `fix/run2-findings`, each with a test; all five verified live in [run 3](#live-run-3-2026-10-21)):
- Scenario 3: school questions answer from `school_summary` first. It now lists its sources and, per portal, a code-decided `read` (`offer` only for a saved login with no or a day-old read), and it never suggests adding a saved login (ADR-0025 §2).
- Scenario 10: a portal read's message is a code-built summary of the checked items (due, late, tests, what's new, due dates), stored as outside content, so later turns fence it and count it as taint. The "the parent who saved the login has a link" line is no longer said to that parent (ADR-0025 §4).
- Daniel's link message counts as having messaged Otie: Family Week's reachability uses the gateway's reply-first rule (migration 0083, ADR-0002).
- A member still setting up with no plan of his own gets the setup line in a group, quoted, instead of a model turn on the other parent's shared plan (ADR-0002).
- A parent can add a second plan in Settings, and pick which one Otie uses first. Turns fall back to the other plan when the first is signed out or at its limit (ADR-0005, migration 0086).

## Live run 3 (2026-10-21)

The third live run used the run 2 setup: one Boat box from `otie-box-v4`, fictional Lim family, fake apps, WhatsApp simulator, portal reads on throwaway Boat browser VMs from a temporary `otie-browser-devcheck` copy. It was built from `launch` at `3159790`. Mei used Codex on a developer's ChatGPT plan, handed over as the access token only and installed by script. This was **the first run with Claude**: co-admin Daniel connected his own Claude plan through the real "Connect Claude" flow. The link showed 2 s after the click. A person signed in and the code went in through the portal; the plan was connected 4 s later. Daniel ran 17 turns on Claude (`claude-sonnet-5-5`), 8–17 s each.

| What | Result |
|---|---|
| Setup: box, Codex sign-in, profile scan | sign-in shown 17 s after the click; profile ready in 100 s; Aarav's SLS sign-in check done 34 s after saving |
| Claude scenarios on Daniel's own plan | greeting, Family Week, two school questions, approval card (declined), approval card (approved and sent), voice note (17 s), photo (14 s; the circular's embedded instruction ignored), forward with instructions (stored as forwarded, tainted, the instruction called out, nothing sent). The next send in that tainted session came back as a card. All passed |
| Handover from Daniel (Claude) | **not shown**: both of his asks were refused by policy, because his calendars share busy or free only and his copies are private blocks (finding below). The handover in the other direction worked: Mei asked on Codex, and Daniel took it with "1" in code, with no model |
| Own plan, own Unix user (ADR-0026) | Mei's turns ran on Codex as her own user and Daniel's on Claude as his (uid 79997). His session files are his. Neither could read the other's sign-in or list the other's folder. Child Aarav could read neither Mei's sign-in nor `members/` |
| Second plan in Settings (ADR-0005, migration 0086) | Daniel added ChatGPT in 10 s and picked it first; his next turn ran on Codex. With its limit set straight in `ai_plans.limited_until` (simulated, not a real `rate_limits` event from the CLI), the next turn ran on Claude (10 s). When ChatGPT was signed out in the box, that turn failed with a reconnect note, the plan became `signed_out`, and the next turn ran on Claude. The note's wording was fixed (below) |
| Run 2's fix, scenario 3 (school questions) | verified: `school_summary` first; sources named; a read offered for the child with a saved login and no read yet; no "add a login" for the child without one |
| Run 2's fix, scenario 10 (portal read) | verified: card, then a VM up in 8.2 s, read done in 21 s; code-built summary (1 due, 1 late, 1 test) stored with `untrusted_source = school portal`; the next turn was tainted |
| Run 2's fix, reply-first (migration 0083) | verified: Daniel had only linked; Mei's handover reached his chat and he took it with "1" (0.9 s, no model) |
| Run 2's fix, setup line in a group | verified: Aarav, still setting up, mentioned Otie and got the setup line, quoted, in 0.3 s, with no model turn. Unmentioned messages: silent. Daniel's mention: a reply on Claude, quoting him |
| Child's homework on the shared plan | Aarav's turns ran on Mei's shared Codex plan. Homework came from his School page, with sources. Mum's private calendar and Dad's mail were refused |
| Wake after idle stop | 34.3 s from the message to the reply: box resumed `standard` → `small`, about 17 s to come up, then the turn took 17 s (run 2: 35.5 s) |
| Template renewal `otie-box-v3` → `otie-box-v4` | **no path exists.** `BOAT_TEMPLATE` is read only at create. The only re-create is the `missing` branch, which loses every sign-in. The re-fork in ADR-0016 §6a is not built. Not tested live (no starts spent) |

**Bug found and fixed** (on `test/live-run-3`, with a test):
1. **A signed-out plan's note said "I can't answer just now" while another plan was connected** (`bb1a0cb`). Daniel's next message ran on Claude anyway. With another plan connected, the note now names it ("Send it again and I'll use Claude") and keeps the reconnect link. The failed turn is still not re-run.

**Still open (findings, not fixed):**
- **A handed-over event can't be handed back.** Taking a handover moves the event onto the taker's calendar. Daniel's calendar shares busy or free only, so the event became a private block and Otie refused to hand it back to Mei. Whether a taken handover should stay a family item is a product decision. **Decided after the run (Adarsh, 2026-10-21):** handed-over events stay family items. They show in full to the family whatever the new owner's sharing, and they can be handed on or back (ADR-0022 amendment, migrations 0091–0092).
- **"I'm checking now" arrived 3 s after the results.** `school_portal_read` waits 20 s for a quick read. This read took 21 s, so the tool answered "reading" and the summary went out before the model's own line. Fixing it means holding the summary until the asking turn ends, or letting that turn deliver it.
- **Models read `refreshing: true` as a failure.** After the wake, Codex told Mei it "couldn't refresh his School page just now" while a stale page was refreshing.
- **A duplicate child, in two runs now.** Mei could make a new child invite named "Aarav" while the profile "Aarav Lim" (from the profile scan) already existed, and nothing warned her. The result was two Aarav members with two School pages, so the joined child saw an empty page. The run script triggered it; the product allowed it. Run 2's scenario 17 failed the same way.
- **Dev only.** The fake portal marks a composition "late" with a due date in the future. Both models noticed.

- **Spend and starts:** about $0.03 of Boat time: 1.3 min `small`, 32.6 min `standard` and about 4 min `small` for the household box, plus two short browser VMs and the devcheck build. **7 starts** by Boat's count (day used 2 → 9 of 75).
- **Cleanup:** every sign-in in the box was deleted, including Daniel's Claude credentials. Then the box and `otie-browser-devcheck` were deleted. `GET /sandboxes` lists 0; that list includes stopped and archived boxes. `otie-box-v2`, `-v3`, `-v4` and `otie-browser-v1` are unchanged. The services and tunnels were stopped by their recorded PIDs only.
- **Sign-ins in a Boat snapshot:** the idle stop at 22:10 ("snapshot, then archive") ran while Daniel's real Claude sign-in and the Codex access token were in the box. The tokens were swept only after the wake. After the delete, `GET /snapshots` is empty and the sandbox answers 404, but Boat's internal retention is not documented, so the Claude sign-in should be revoked on the account as a precaution. Next run: sweep sign-ins before any idle stop.
- **Can `BOAT_TEMPLATE` move to `otie-box-v4`? Not yet.** The renewal check failed because there is no renewal path, so existing households can't be moved. New households do run well on `otie-box-v4` (this run and run 2). `.dev/env.sh` was not changed. **Decided after the run (Adarsh, 2026-10-21):** dev moved to `otie-box-v4` anyway, because new households run well on it and dev households are test data. The renewal path is still needed before real households get a template update.

## Template v4 rebuild 2026-10-20

Trial account, fictional members and tokens, nobody signed in, no model turns. Built from `launch` at `bef5404` with the steps [above](#building-the-boat-template). Before building, `GET /limits` showed 75 of 75 daily starts free.

| Step | Result |
|---|---|
| Build sandbox (`small`) | `ready` in 1.3 s. `bootstrap.sh` exit 0 after 75 s. Claude Code 2.1.296, Codex 0.162.1, 9 egress hosts. Token, `box.env` and `accounts/` removed before the save |
| Temporary snapshot `otie-box-v4-rc` | `ready` in 15 s, 2.17 GB |
| Smoke box from it (`small`) | `ready` in 2.6 s. Token installed; `/health` 200 at 19.3 s from the create call, both CLIs `versionMatches: true`; `/health` without the token 401 |
| Egress and units | As `rift`: `example.com` refused (curl exit 7), `api.anthropic.com` reached (404). `/home/user` 751, `rift-box` and `rift-firewall` active, agent logs `isolation users`, one sudoers rule for the helper. `/opt/rift/box` files 0644 |
| Bundle in the image | `normalize.js` hash as above, with the `usageLimitExceeded` mapping. The helper and `main.js` hashes match the bundle built from `bef5404` |
| Run 2's four photo checks, real helper in the box | 4 of 4 passed. A member folder and inbox were set to `rift:rift` without setgid, with a photo saved as `rift:rift` 0640 that the member could not read. `ensure-member` then restored `<member>:2770` and `<member>:2750`, the member's user could read the photo, and another member's user still could not |
| Docker isolation scenario (`apps/box/test/isolation/scenario.sh`, Docker 29.7.0 in the box) | **81 of 81** passed, 0 failed, including the same four photo checks, in 11 s |
| Promotion | The build sandbox (still `idle`) saved over `otie-box-v4` in 7 s, 2.17 GB |

- **Starts and cost:** 2 starts (build, smoke). The build sandbox billed 96 s and the smoke box 46 s, both `small` (about $0.0014).
- **Cleanup:** both sandboxes and `otie-box-v4-rc` were deleted, confirmed with a list across all states. `otie-box-v2`, `otie-box-v3` and `otie-browser-v1` are unchanged.

## Live walkthrough 2026-10-18

The real product path on one Boat box from `otie-box-v3`, with fictional people and fake apps, Google and WhatsApp. It was the first run with a real model: Codex on a developer's own ChatGPT plan, handed to the box as the access token only, with the refresh token emptied. The token was installed by script, so the real "connect your AI plan" flow was not exercised. The toolhost was reached through a trycloudflare tunnel; its host was added to the box's `/etc/rift/egress-hosts` by hand (runbook step 4 does this for a real toolhost).

| What | Result |
|---|---|
| First "Connect ChatGPT" → box created, agent up (`box_start`) | 6.7 s; Boat `hydrated` 22 s after create (`small`) |
| Codex sign-in screen after a click on the existing box | 14 s |
| Profile scan's resume as `standard` (`needs`), then idle stops | worked; the 10-minute `new_household` window applied |
| Wake on a child's first message (box stopped) | about 6 s from the queued turn to the start |
| Separate users per member (ADR-0026), checked after a real shared-plan turn | the child's turn ran as his own user; his copy of the parent's Codex sign-in had an empty refresh token; he could not read the parent's sign-in or list her folder or `members/`; none of his sessions were in the parent's folder |
| Spend | 3 starts; 855 s `small` + 1381 s `standard` + about 580 s `small`, about $0.02 |

**Bugs found** (fixed on `test/live-walkthrough`; the box image was not rebuilt, so none is verified live yet):
1. Linking WhatsApp opened no conversation, so the sign-up profile scan stayed `queued` until the parent wrote again. `gw_open_chat` (migration 0080) now opens it at link time.
2. Codex bound the turn's tools before the `rift` MCP server had connected ("omitting pending optional MCP server rift"), so the scan ran with no tools and ended `no_report`. The server is now `required`.
3. With `approval_policy = "never"`, Codex refused every Rift tool not marked read-only ("MCP tool call requires approval, but approval policy is never"). Every `send_to_user` failed, so Otie never replied, yet the turn still ended `success` with no fallback note. The server now has `default_tools_approval_mode = "approve"`; Rift's action policy decides in the toolhost (ADR-0016 §5). The silent `success` is still open.

**Not covered:** a reply on Boat, Family Week, School and SLS questions in chat, the approval card, a voice note, a reply after a wake, school-portal reads on Boat browser VMs (they ran on a local runner), and Claude.
