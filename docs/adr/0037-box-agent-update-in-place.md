# ADR-0037: Update the box agent in place on wake, so fixes reach every household's box

- **Status:** Accepted (Adarsh, 2026-11-13: "okay", with the condition that file support is native, not a workaround; see Decision §8).
- **Date:** 2026-11-13
- **Deciders:** Adarsh
- **Notion record:** to be logged (box agent updates)
- **Related:** ADR-0016 §6a (fresh box / re-fork, not built), ADR-0014 (media), ADR-0036 (`/review`), OT-108, OT-056 (`repairSystem`)

## Context

A household's box runs the box agent (`/opt/rift/box`, the `rift-box` unit), the isolation helper (`/opt/rift/bin/rift-userctl`) and its sudoers rule, all from the template the box was created from. Boat keeps the whole disk across stops, so **an existing box never gets a newer agent** (box-manager.md: "Existing boxes keep their old image"). ADR-0016 §6a plans a re-fork, a new box from the current template with the workspace copied over, but it isn't built. Its open question is how members keep their Claude and ChatGPT sign-ins: those live in the workspace's `accounts/` folder, so a re-fork either moves CLI credentials between machines or signs everyone out.

Two fixes merged or about to merge need a newer agent in every box:
- **OT-108 (#113):** the agent must accept and check `.md`, `.txt` and `.csv` uploads. Otherwise Otie can't read a tester's Markdown file.
- **ADR-0036 `/review` (#101):** the reviewer endpoint, the `rift-userctl --cwd` option, the `CLAUDE_CODE_DISABLE_CLAUDE_MDS` sudoers entry and `/var/lib/rift-review`. Otherwise browser auto mode does nothing for existing families.

There's already a working path into an existing box as root. On every create and wake, `BoatBoxProvider.repairSystem` checks the template's system files under a lock, and if any are missing it writes `install-units.sh` into the box and runs it with `sudo` (OT-056, OT-059). Boat's `exec` runs as `user`, who has passwordless sudo, and Boat keeps changes under `/opt` and `/etc` across stops.

## Decision drivers

1. Agent fixes reach every household on its next wake, not only new households.
2. Nobody's AI plan sign-in moves or breaks.
3. No agent restart under a running turn.
4. Fails safe: a failed update leaves the old agent running and the wake still succeeds, as before.
5. Small, reusing what `repairSystem` already does.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Full re-fork (ADR-0016 §6a) | Also refreshes the OS, the CLIs and Boat's image; a truly fresh box | Moves or drops sign-ins (the open question); copies the workspace between machines; slow (a create plus a copy); a few days to build and check live |
| **B. Update the agent in place on wake** | No new box, no copy, sign-ins untouched; reuses `repairSystem`'s path; reaches every box on its next wake | Doesn't update the CLIs or the OS: those still need A or a template; adds an upload on the first wake after a deploy |
| C. Inline small text documents in the gateway | Fixes OT-108 without the box | Puts document text in Postgres (against ADR-0014's "files stay in the box"); doesn't help `/review` |

## Decision

Option B. Option A is still needed later for CLI and OS updates; this ADR doesn't replace it.

1. **Versioned bundle.** The box agent bundle (`apps/box`, built deterministically by `apps/box/deploy/bundle.Dockerfile`) is a tarball whose version is its own SHA-256. The hash isn't stored inside the tarball, since it can't contain its own hash. `/opt/rift/box/VERSION` holds it only once the new agent is proven (§4), so an install cut short is retried on the next wake, not skipped as current. The bundle holds the agent, `install-units.sh` (isolation helper, sudoers rule, units) and the token helper. The deploy builds it once per release into `/opt/otie/box-agent/<tag>.tgz` and mounts it into the services that create and wake boxes (worker, gateway) as `BOX_AGENT_BUNDLE`, the same bytes in each.
2. **Installer from the provider's own code.** `install-agent.sh` isn't taken from the tarball. The provider writes it into the box from its own copy (`INSTALL_AGENT_SH`, kept identical to `apps/box/deploy/boat/install-agent.sh` by a test), as `repairSystem` writes `INSTALL_UNITS_SH`: under a random `/tmp` name, checked to still be `user`'s own regular file, then copied by root into root-only `/var/lib/rift-scripts/` and run from there. A member's CLI can write to `/tmp`, so root never runs a script from a fixed `/tmp` path. So the script that checks the hash is itself the deployed code, not something from the box.
3. **When.** On every create, and on a wake whose resume this process made itself, after `repairSystem` and before the token step, `BoatBoxProvider.updateAgent`:
   - checks the box's `VERSION` with one shared-lock check; if it differs, the same command touches `/tmp/rift-agent-updating`, the mark that an update is under way;
   - uploads the tarball to `/tmp` in 3 MiB base64 parts, then runs `flock <units lock> sh -c '<version matches> || { join the parts && sudo bash /tmp/rift-install-agent.sh <tarball> <version> <egress hosts>; }; remove the mark'` with a 180 s limit;
   - after the token step has the agent running, promotes `VERSION.pending` to `VERSION` if the installer left one.

   A wake whose resume got Boat's 409 (another process already woke the box) never updates: someone may be using it. It **waits out the other process's update** instead, before the box is handed to its caller. It waits while the mark is fresh (under 240 s old, so a process that died mid-update doesn't block it), plus up to 10 s while the version still differs, for a process that hasn't marked yet. The cap is two minutes. Then it takes the units lock shared, which waits for a running installer. A fallback resume of this process's own (a refused size, or a resume after the stop finished) still counts as its own.
4. **`install-agent.sh`** (root):
   - checks the tarball's SHA-256 against the expected version and refuses on a mismatch;
   - unpacks into `/opt/rift/box.new` and swaps it with `/opt/rift/box`. The old one is kept as `/opt/rift/box.prev` until the next update. If the current one was never proven, the last proven `box.prev` is put back first, so `box.prev` is always an agent that worked;
   - **never under work:** waits up to a minute for the running agent's `/metrics` to show no turn, transcription or sign-in, and if it stays busy, puts the old files back and exits 6 (postponed to the next wake). Once idle, it stops the agent at once, so nothing new is admitted while the units are rewritten;
   - runs the new bundle's `install-units.sh` (which checks the sudoers rule with `visudo -c`);
   - restarts `rift-box` and waits for it to listen, **only when the token is there**, then writes `VERSION`. On a create, or a resume that lost the token (OT-055), the unit's `ConditionPathExists=/etc/rift/box.env` would keep it down. There it writes `VERSION.pending`; the token helper's own restart, the next step, starts the new agent, and the provider promotes the version once that agent is active.

   On any failure it puts `box.prev` back, **runs `box.prev`'s own `install-units.sh`** (so the units, the sudoers rule and `rift-userctl` are the old agent's again, not the new bundle's), restarts, and exits non-zero.
5. **Never under a turn.** The update runs only in `create` and in `start` after this process's own resume, before that process hands the box to anyone. A second process waking the box at the same time waits for the update before it hands the box out (§3). A box already running isn't updated until it next stops and wakes; the warm window makes that minutes to hours. The units lock stops two installers running at once. A process that didn't resume the box itself doesn't try at all, so a failed update isn't retried by a second waker under the first one's turn. **Remaining gap, accepted (review bot on #115):** a process whose record says `running` takes the warm path and calls no `start`, so it doesn't wait. That record can be stale when Boat stopped the box on its own safety TTL. If another process is then waking and updating it, a turn that process posts between the installer's last idle `/metrics` read and its `systemctl stop` is killed. A turn posted after the stop finds the port closed and is retried as unhealthy. The window is milliseconds, and the message gets an error reply. Closing it needs the agent to stop admitting work before the idle check (a drain flag). The agents on today's boxes don't have one, so it can't help this first update. Follow-up: add `POST /drain` to the agent, and have the installer call it first when the running agent supports it.
6. **Fails safe.** If the update fails, the provider logs `box_agent_update_failed` (box id, to version, step) and the wake goes on with the old agent. Callers already handle an old agent: `/review` answers 404, which means a card, and a text upload the old agent refuses is shown as "couldn't open it". A success logs `box_agent_updated`.
7. **CLIs, the OS and Boat's image are out of scope.** They wait for the re-fork (Option A), whose sign-in question stays open.
8. **Files stay native (Adarsh, 2026-11-13).** Every document Otie reads is the real file in the family's box inbox, checked by the box and opened with the agent's own file tool, as photos and PDFs are. Document text is never stored in Postgres (Option C is rejected). Formats the CLIs can't read directly (`.docx`, `.xlsx`) are converted to text **by the box agent**, inside the box, when the upload arrives. The text is saved next to the original (`<id>.docx` → `<id>.docx.md`) and the prompt points Otie at it. The converters ship in the agent bundle, so this update delivers them.

A recorded `app.boxes.agent_version` column was in the first draft. It's left out for now: the box's own `VERSION` file is the truth, and the two log events give ops the same view. Add it if a dashboard needs it.

## Consequences

- Positive: every household gets OT-108 and `/review` on its next wake after the deploy. No sign-in moves. Future agent fixes ship the same way.
- Negative / accepted risks:
  - The first wake after a deploy takes longer: the bundle upload plus an agent restart, and up to a minute's wait if the agent is busy. Each wake counts as one Boat start anyway; the update adds no start.
  - An agent version can get ahead of the CLIs and OS it was tested with. The bundle must keep working with the oldest template still in use (`otie-box-v4`), which CI's box tests and a live check cover.
  - Root runs one more script in the box, with the same trust as `install-units.sh`. The script comes from the provider's own code, like `install-units.sh`, and the tarball is hash-checked by it.
- Follow-ups:
  1. Bundle build and version in the deploy, `install-agent.sh` and `BoatBoxProvider.updateAgent` with tests (#115). The portal on Vercel has no bundle, so a box it creates at sign-up gets the update the first time the worker or gateway resumes it after a stop.
  2. A live check on staging with a fictional household on `otie-box-v4-staging`: update, then a turn, `/review`, an `.md` upload and a sign-in still working.
  3. Then turn `BROWSER_AUTO` on (ADR-0036), and tell the testers about `.md` files.

## Validation

- After a deploy, boxes woken since log `box_agent_updated` to the release's version, and `box_agent_update_failed` stays at zero (or only `busy`, retried on the next wake).
- Staging live check (follow-up 2) passes.
- Revisit if an update ever breaks a sign-in or a turn, or if CLI or OS fixes become urgent (then build the re-fork).

## References

- docs/engineering/box-manager.md ("Template renewal before launch", "Building the Boat template")
- packages/box-provider-boat/src/provider.ts (`repairSystem`, `updateAgent`, `INSTALL_UNITS_SH`, `INSTALL_AGENT_SH`)
- apps/box/deploy/boat/install-agent.sh
- docs/research/boat-dev.md (persistence: `/opt` and `/etc` changes are kept)
