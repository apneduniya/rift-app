# Household boxes: runbook

> Status: **Draft** · 2026-10-17, sizing 2026-10-18 · Owner: Adarsh · Running, inspecting and moving the per-household agent boxes (ADR-0016 §1a, §6a, §8 as built).

Each household has one box: a machine running the box agent and the unmodified Claude Code and Codex CLIs. Every member who connects a plan signs in inside it, in their own folder. The box manager creates the box at the first sign-in, starts it when a turn arrives, and stops it after 10 idle minutes; each start picks a size (below). It never deletes a box on its own.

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
| `BOAT_TEMPLATE` | boat | Named snapshot of the box template, e.g. `rift-box-v1` |
| `BOX_MIN_CLASS`, `BOX_MAX_CLASS` | local, boat | Caps on the size class a start may pick (`small`, `standard`, `large`; defaults `small` and `large`). Set both to `standard` to pin every box to 8 GB |
| `BOAT_LARGE_TYPE` | boat | What the `large` class runs on: `large` (default; 8 vCPU, 16 GB) or `xlarge` (16 vCPU, 32 GB; needs Boat's $100 plan) |
| `BOAT_MACHINE_TYPE` | boat | **Deprecated, testing only.** Pins every Boat box to one type (`small`, `default`, `large`, `xlarge`) and overrides dynamic sizing. Unset by default; remove after the Boat spike |
| `BOAT_ORG`, `BOAT_API_BASE` | boat | Optional: bill to an organization; API base (default `https://boat.dev/api/v1`) |

Voice notes (ADR-0014 as built), read by the box agent:

| Variable | What |
|---|---|
| `WHISPER_MODEL` | The multilingual `small` model (`ggml-small.bin`). Unset or missing: every voice note answers `unavailable` (locally, a dev-only reply says how to set it up) |
| `WHISPER_FALLBACK_MODEL` | The `base` model, used instead when free memory is under 1.5 GB |
| `WHISPER_BIN`, `FFMPEG_BIN` | Default `whisper-cli` and `ffmpeg` on `PATH` |
| `WHISPER_THREADS` | Default: the box's vCPUs (2 on `small`, 4 on `standard`) |

The box image sets these (`/opt/whisper` in the Docker image, `/opt/rift/whisper` on Boat). The gateway reads the same `BOX_*` settings as the worker: it hands attachments to the household box, starting it if needed.

`scripts/dev/up.sh` adds the `local` settings to `.dev/env.sh` once. It never overwrites settings that are already there.

## Building the Boat template

1. Bundle the box agent: `pnpm --filter "@rift/box..." build && pnpm --filter @rift/box deploy --prod --legacy /tmp/rift-box && tar -czf /tmp/rift-box.tgz -C /tmp/rift-box .`
2. Create a sandbox with no account secrets: `boat new --type small --no-env`.
3. Copy `/tmp/rift-box.tgz` and `apps/box/deploy/boat/bootstrap.sh` into it with `boat scp`.
4. Add the toolhost's hostname to `/etc/rift/egress-hosts`, then run `bash bootstrap.sh` inside the sandbox.
5. Save the template: `boat snapshot <sandbox id> rift-box-v<N>`. Set `BOAT_TEMPLATE` to it, then delete the build sandbox.

Existing boxes keep their old image. To move a household to a new template, run the re-fork step from ADR-0016 §6a (not built yet).

## Operating

- **Look up a box:** `select id, household_id, driver, external_id, status, endpoint, last_used_at from app.boxes where household_id = …` (as the migration role; the app role has no access). Never select `secret_envelope` into logs or tickets.
- **Stop a box now:** set `last_used_at` to more than 10 minutes ago. The next `box-sweep` (every minute) stops it. Stopping keeps everyone's sign-ins.
- **Delete a box:** only on account deletion or on a support request. Use `BoxManager.destroy(boxId)`. It refuses while any member has a plan sign-in, unless forced. Deleting signs everyone in that household out and removes their CLI history; Rift's own data stays in Postgres.
- **Local boxes:** `scripts/dev/down.sh` stops them. To start over, `rm -rf .box-dev/boxes` and delete the `app.boxes` rows.
- **Cold start:** a turn for a stopped box waits for the start, up to 90 s. Measured locally: 0.15–0.5 s. On Boat, "a few seconds" (docs), not yet measured.
- **Stopped too long:** Boat deletes a stopped sandbox's disk after 14 days. The sweep wakes signed-in boxes after 12 days, at most 2 per sweep. Each wake counts as a Boat start (12/min, 60/h, 200/day on the $20 plan).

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
- **Old template, no metrics:** `/metrics` exists only in box images built after 2026-10-18. Boxes on an older Boat template size only from the caller's hint and the household's pending work. They keep no usage history, and they are never resized while running (`no_metrics`). Rebuild the template (above) to get it.
- **Pin a size** (for example while measuring): set `BOX_MIN_CLASS` and `BOX_MAX_CLASS` to the same class. `BOAT_MACHINE_TYPE` still works for testing, but it is deprecated.
- **For long jobs (profile scan, school extraction):** start the box with `{ work: "long_job" }`, or set `box: { work: "long_job", needs: "standard" }` on the opened turn. Use `needs: "large"` only for jobs known to be heavy.

## Voice notes, photos and PDFs (ADR-0014 as built)

- **Where files go:** the gateway uploads each attachment of a known user's message to Otie into the turn folder's inbox in the household box: `members/<user id>/inbox/<message id>.<ext>`, or `groups/<group id>/inbox/…` for a group mention. Postgres keeps only the state and that path (`messages.media`). Nothing removes inbox files yet (retention is a follow-up).
- **Set up transcription locally:** `scripts/dev/whisper.sh` (downloads `ggml-small.bin`, 466 MiB, and checks its SHA-256; `scripts/dev/whisper.sh base` for the fallback) and `brew install whisper-cpp ffmpeg`. `scripts/dev/up.sh` then adds `WHISPER_MODEL` to `.dev/env.sh`; box agents started after that pick it up (local boxes inherit it). Without it, a voice note gets the dev-only "(dev) Voice notes aren't set up on this machine" reply.
- **Try it in the simulator:** in http://localhost:4800 click the microphone, speak, then click stop to send a voice note (it arrives as `audio/webm`), or attach a photo or PDF. Typing shows while the note is transcribed; the turn sees `[voice note, 0:12] <what you said>`.
- **One at a time:** each box transcribes one note at a time (a queue of up to 20), one `whisper-cli` process per note, so memory stays at one model.
- **Measured on an M2 Mac (CPU only, 4 threads, `small`, 2026-10-17, synthetic clips):** a 64 s note took 25.6 s (about 0.4× real time); short notes cost 9–16 s each, because Whisper always works on a 30-second window; peak memory 0.79–1.04 GB. All five scope languages were detected correctly (en, zh, ms, hi, ta). With Metal (the Mac default) the same short notes take 2–4 s. Boat figures are a spike item.
- **Delete a family's files:** they live in the box workspace; destroying the box (above) removes them.

## Spike checklist (Boat, needs the account)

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
12. Dynamic sizing: stop a box, resume it with `{"type":"default"}`, and confirm `Sandbox.type` and the vCPU count change. Try shrinking a `default` box to `small` to see whether `type_too_small` comes back as 409 or 400. Confirm `/proc/pressure/memory` and `oom_kill` in `/proc/vmstat` exist in a Boat guest. Measure one Claude Code turn's peak memory, to check the 60% threshold.
