# Household boxes: runbook

> Status: **Draft** · 2026-10-17 · Owner: Adarsh · Running, inspecting and moving the per-household agent boxes (ADR-0016 §1a, §6a, §8 as built).

Each household has one box: a machine running the box agent and the unmodified Claude Code and Codex CLIs. Every member who connects a plan signs in inside it, in their own folder. The box manager creates the box at the first sign-in, starts it when a turn arrives, and stops it after 10 idle minutes. It never deletes a box on its own.

## Modes (`BOX_MODE`)

| Mode | Where boxes run | Use |
|---|---|---|
| `local` | One box agent process per household on this machine, ports `BOX_LOCAL_PORTS` (4910–4999), files in `.box-dev/boxes/<box id>/` | `pnpm dev:up` default |
| `shared` | The single box agent on :4900, on the developer's own sign-in (`RIFT_DEV_CLAUDE_CONFIG_DIR`) | Quick personal testing: set `BOX_MODE=shared` in `.dev/env.sh` |
| `boat` | One Boat sandbox per household | Staging and production (the only mode allowed with `RIFT_ENV=production`) |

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
| `BOAT_TEMPLATE` | boat | Named snapshot of the box template: `otie-box-v1` (built 2026-10-18) |
| `BOAT_MACHINE_TYPE` | boat | `default` (the default: 4 vCPU, 8 GB, decided 2026-10-17), `small`, `large`, `xlarge` |
| `BOAT_ORG`, `BOAT_API_BASE` | boat | Optional: bill to an organization; API base (default `https://boat.dev/api/v1`) |

Voice notes (ADR-0014 as built), read by the box agent:

| Variable | What |
|---|---|
| `WHISPER_MODEL` | The multilingual `small` model (`ggml-small.bin`). Unset or missing: every voice note answers `unavailable` (locally, a dev-only reply says how to set it up) |
| `WHISPER_FALLBACK_MODEL` | The `base` model, used instead when free memory is under 1.5 GB |
| `WHISPER_BIN`, `FFMPEG_BIN` | Default `whisper-cli` and `ffmpeg` on `PATH` |
| `WHISPER_THREADS` | Default 4 (Boat `default` has 4 vCPU) |

The box image sets these (`/opt/whisper` in the Docker image, `/opt/rift/whisper` on Boat). The gateway reads the same `BOX_*` settings as the worker: it hands attachments to the household box, starting it if needed.

`scripts/dev/up.sh` adds the `local` settings to `.dev/env.sh` once. It never overwrites settings that are already there.

## Building the Boat template

Done this way on 2026-10-18 (REST API, no Boat CLI; `boat …` equivalents work too). It took about 5 minutes; the bootstrap itself ran in 49–57 s.

1. Bundle the box agent: `pnpm --filter "@rift/box..." build && pnpm --filter @rift/box deploy --prod --legacy /tmp/rift-box && COPYFILE_DISABLE=1 tar --no-xattrs -czf /tmp/rift-box.tgz -C /tmp/rift-box .` (1.3 MB; the `tar` flags keep macOS `._*` files out).
2. Create a `default` sandbox with no account secrets and no monitoring: `POST /sandboxes {"type": "default", "ttlSeconds": 7200, "noEnv": true, "monitoring": false}` with an `Idempotency-Key`. A deploy from the template inherits `noEnv` from this sandbox ([`from`](https://boat.dev/openapi.yaml)).
3. Copy `/tmp/rift-box.tgz` and `apps/box/deploy/boat/bootstrap.sh` to `/tmp` in the sandbox: `PUT /sandboxes/{id}/files` with `encoding: base64` (5 MiB limit).
4. Optional: put the toolhost's hostname in `/etc/rift/egress-hosts` first. The script keeps it and adds the provider hosts.
5. Run the script detached, since it outlasts the 600 s limit on synchronous commands: `POST /sandboxes/{id}/commands {"command": "nohup bash -c 'bash /tmp/bootstrap.sh > /tmp/bs.log 2>&1; echo $? > /tmp/bs.rc' >/dev/null 2>&1 &"}`. Then poll `/tmp/bs.rc`.
6. Optional: check the agent. Install a throwaway token, `curl` `/health` on `127.0.0.1:4900`, then **remove it before saving**: `systemctl stop rift-box`, `rm /etc/rift/box.env`, `rm -rf /home/user/workspace/accounts`. Otherwise every box starts with that token.
7. Save the template: `POST /named-snapshots {"sandboxId": "<id>", "name": "otie-box-v<N>"}`, then poll `GET /named-snapshots/otie-box-v<N>` until `status` is `ready` (7–10 s). Saving an existing name replaces it; boxes already deployed keep their copy ([named snapshots](https://docs.boat.dev/snapshots/templates.md)). Set `BOAT_TEMPLATE`, then delete the build sandbox (`DELETE` with `X-Ascii-Confirm-Delete: <id>`).

Current template: **`otie-box-v1`** (2026-10-18; 2.14 GB; box agent from `launch` at `1f6a4a1`, Claude Code 2.1.296, Codex 0.162.1, whisper.cpp v1.9.5).

Existing boxes keep their old image. To move a household to a new template, run the re-fork step from ADR-0016 §6a (not built yet).

## Operating

- **Look up a box:** `select id, household_id, driver, external_id, status, endpoint, last_used_at from app.boxes where household_id = …` (as the migration role; the app role has no access). Never select `secret_envelope` into logs or tickets.
- **Stop a box now:** set `last_used_at` to more than 10 minutes ago. The next `box-sweep` (every minute) stops it. Stopping keeps everyone's sign-ins.
- **Delete a box:** only on account deletion or on a support request. Use `BoxManager.destroy(boxId)`. It refuses while any member has a plan sign-in, unless forced. Deleting signs everyone in that household out and removes their CLI history; Rift's own data stays in Postgres.
- **Local boxes:** `scripts/dev/down.sh` stops them. To start over, `rm -rf .box-dev/boxes` and delete the `app.boxes` rows.
- **Cold start:** a turn for a stopped box waits for the start, up to 90 s. Measured locally: 0.15–0.5 s. On Boat, resume to the first `/health` 200 through the route took 7–14 s (spike results below).
- **Stopped too long:** Boat deletes a stopped sandbox's disk after 14 days. The sweep wakes signed-in boxes after 12 days, at most 2 per sweep. Each wake counts as a Boat start (12/min, 60/h, 200/day on the $20 plan).

## Voice notes, photos and PDFs (ADR-0014 as built)

- **Where files go:** the gateway uploads each attachment of a known user's message to Otie into the turn folder's inbox in the household box: `members/<user id>/inbox/<message id>.<ext>`, or `groups/<group id>/inbox/…` for a group mention. Postgres keeps only the state and that path (`messages.media`). Nothing removes inbox files yet (retention is a follow-up).
- **Set up transcription locally:** `scripts/dev/whisper.sh` (downloads `ggml-small.bin`, 466 MiB, and checks its SHA-256; `scripts/dev/whisper.sh base` for the fallback) and `brew install whisper-cpp ffmpeg`. `scripts/dev/up.sh` then adds `WHISPER_MODEL` to `.dev/env.sh`; box agents started after that pick it up (local boxes inherit it). Without it, a voice note gets the dev-only "(dev) Voice notes aren't set up on this machine" reply.
- **Try it in the simulator:** in http://localhost:4800 click the microphone, speak, then click stop to send a voice note (it arrives as `audio/webm`), or attach a photo or PDF. Typing shows while the note is transcribed; the turn sees `[voice note, 0:12] <what you said>`.
- **One at a time:** each box transcribes one note at a time (a queue of up to 20), one `whisper-cli` process per note, so memory stays at one model.
- **Measured on an M2 Mac (CPU only, 4 threads, `small`, 2026-10-17, synthetic clips):** a 64 s note took 25.6 s (about 0.4× real time); short notes cost 9–16 s each, because Whisper always works on a 30-second window; peak memory 0.79–1.04 GB. All five scope languages were detected correctly (en, zh, ms, hi, ta). With Metal (the Mac default) the same short notes take 2–4 s. On Boat `default`, a 60 s note takes 7–11 s (spike results below).
- **Delete a family's files:** they live in the box workspace; destroying the box (above) removes them.

## Spike checklist (Boat, needs the account)

Status after the first spike: see [Spike results 2026-10-18](#spike-results-2026-10-18). Done: 2, 3, 4 (with a test stream), 6 (resume only), 8, 10 (with a test stream). Partly done: 1 (template only; the manager can't reach a Boat box yet, see driver bug 1), 7 (signed out only), 9 (1-minute note only, no turn running at the same time). Open: 5, 11, the 10-minute note, and the Singapore ↔ EU round trip.

1. Bootstrap a template and create a box through the manager.
2. Confirm the `rift` user can reach `/home/user/workspace`.
3. Confirm `/health` answers through the hosted route, with and without the `Authorization` header (the agent also accepts `X-Rift-Box-Token`).
4. Stream a 3-minute `/turn` through the route.
5. Run Claude and Codex sign-in for two members of one household and confirm each sees only their own.
6. Measure resume → `/health`, and Singapore ↔ EU round trips.
7. Confirm the egress allowlist blocks everything else and Boat health stays `ok`.
8. Confirm monitoring off keeps no command history.
9. Time `whisper-cli` (`small`, 4 threads) on a 1-minute and a 10-minute synthetic note on the `default` machine, with a turn running at the same time; check peak memory stays under 8 GB.
10. Stream a 10-minute `/media/transcribe` (keep-alive lines every 15 s) through the hosted route.
11. Upload a 20 MB PDF through the hosted route.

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
  - `codex app-server` start: `github.com`, which was refused. This looks like Codex's plugin sync: it left `.tmp/plugins.sync.lock` and `.tmp/git-*` in `CODEX_HOME`. Either turn it off in the Codex config or accept the refusal; github.com is not on the list.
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

**Driver bugs (not fixed here; `packages/box-manager` and `packages/box-provider-boat` are being changed on `feat/box-sizing`)**
1. **Route token.** `BoatBoxProvider.endpoint()` puts `_token` in `BoxAccess.query`, and `boxUrl()` adds it to every request. Boat then answers with a redirect and `fetch` ends at `403`, so no Boat box is reachable. The fix is to send the route token as a header, `Cookie: _port_auth=<token>`. For example, `BoxAccess` gets `headers`, stored with the box secrets, and `boxHeaders()` merges them in. Keep `Authorization` and `X-Rift-Box-Token` as they are: both pass through.
2. `BoatBoxProvider.create` falls back to `machineType ?? "small"`. `box-runtime` passes `BOAT_MACHINE_TYPE`, so this only matters when that is unset. `default` would match the decided box size.
