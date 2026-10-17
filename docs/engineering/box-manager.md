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
| `BOAT_TEMPLATE` | boat | Named snapshot of the box template, e.g. `rift-box-v1` |
| `BOAT_MACHINE_TYPE` | boat | `small` (default), `default`, `large`, `xlarge` |
| `BOAT_ORG`, `BOAT_API_BASE` | boat | Optional: bill to an organization; API base (default `https://boat.dev/api/v1`) |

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

## Spike checklist (Boat, needs the account)

1. Bootstrap a template and create a box through the manager.
2. Confirm the `rift` user can reach `/home/user/workspace`.
3. Confirm `/health` answers through the hosted route, with and without the `Authorization` header (the agent also accepts `X-Rift-Box-Token`).
4. Stream a 3-minute `/turn` through the route.
5. Run Claude and Codex sign-in for two members of one household and confirm each sees only their own.
6. Measure resume → `/health`, and Singapore ↔ EU round trips.
7. Confirm the egress allowlist blocks everything else and Boat health stays `ok`.
8. Confirm monitoring off keeps no command history.
