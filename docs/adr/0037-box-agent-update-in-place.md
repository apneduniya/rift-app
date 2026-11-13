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

1. **Versioned bundle.** The box agent bundle (`apps/box`, built as in box-manager.md step 1) gets a version: the SHA-256 of the bundle tarball, written into it as `/opt/rift/box/VERSION`. The bundle includes the agent, `rift-userctl`, the token helper and a new `install-agent.sh` (below). The deploy builds it once per release and makes it available to the services that create and wake boxes (portal, worker, gateway) as a file next to their code. It's the same bytes in each, checked by the hash.
2. **On every create and wake**, after `repairSystem` and before the token step, `BoatBoxProvider.updateAgent`:
   - reads the box's `VERSION` with one shared-lock check: `flock -s <lock> cat /opt/rift/box/VERSION`;
   - if it differs from the deploy's version, uploads the tarball to `/tmp/rift-box-agent.tgz` in 512 KiB parts (as the template build does), then runs `flock <lock> sh -c '<version matches> || sudo bash /tmp/rift-install-agent.sh <expected hash>'` with a 180 s limit.
3. **`install-agent.sh`** (root, run only by the provider):
   - checks the tarball's SHA-256 against the expected hash and refuses on a mismatch;
   - unpacks into `/opt/rift/box.new` and swaps it with `/opt/rift/box` (the old one is kept as `/opt/rift/box.prev` until the next update);
   - installs `rift-userctl` and the token helper with their modes;
   - rewrites `/etc/sudoers.d/rift-userctl`, checked with `visudo -c` first;
   - creates `/var/lib/rift-review` (agent-owned, 0711);
   - restarts `rift-box` and waits for `/health`.

   On any failure it puts `box.prev` back, restarts, and exits non-zero.
4. **Never under a turn.** The update runs only in `create` and `start`, before the box manager hands the box to anyone. A box already running isn't updated until it next stops and wakes; the warm window makes that minutes to hours. The same lock as `repairSystem` stops two wakers from updating at once.
5. **Fails safe.** If the update fails, the provider logs `box_agent_update_failed` (box id, from and to versions, step) and the wake goes on with the old agent. Callers already handle an old agent: `/review` answers 404, which means a card, and a text upload the old agent refuses is shown as "couldn't open it".
6. **Recorded.** `app.boxes.agent_version` (a new nullable column) is set after a successful update or create, for ops visibility. The provider never trusts it over the box's own `VERSION` file.
8. **Files stay native (Adarsh, 2026-11-13).** Every document Otie reads is the real file in the family's box inbox, checked by the box and opened with the agent's own file tool, as photos and PDFs are. Document text is never pasted into the message or stored in Postgres (Option C is rejected). Formats the CLIs can't read directly (`.docx`, `.xlsx`) are converted to text **by the box agent**, inside the box, when the upload arrives. The text is saved next to the original (`<id>.docx` → `<id>.docx.md`) and the prompt points Otie at it. The converters ship in the agent bundle, so this update delivers them.
7. **CLIs, the OS and Boat's image are out of scope.** They wait for the re-fork (Option A), whose sign-in question stays open.

## Consequences

- Positive: every household gets OT-108 and `/review` on its next wake after the deploy. No sign-in moves. Future agent fixes ship the same way.
- Negative / accepted risks:
  - The first wake after a deploy takes longer: about 1.3 MB of upload plus an agent restart, roughly 5–10 s. Each wake counts as one Boat start anyway; the update adds no start.
  - An agent version can get ahead of the CLIs and OS it was tested with. The bundle must keep working with the oldest template still in use (`otie-box-v4`), which CI's box tests and a live check cover.
  - Root runs one more script in the box, with the same trust as `install-units.sh`. The script and tarball are hash-checked.
- Follow-ups:
  1. Bundle build and version in the deploy (`deploy/staging/deploy.sh`, the portal build).
  2. `install-agent.sh` plus `BoatBoxProvider.updateAgent`, with tests.
  3. Migration for `agent_version`.
  4. A live check on staging with a fictional household on `otie-box-v4-staging`: update, then a turn, `/review`, an `.md` upload and a sign-in still working.
  5. Then turn `BROWSER_AUTO` on (ADR-0036), and tell the testers about `.md` files.

## Validation

- After a deploy, `app.boxes.agent_version` on boxes woken since matches the release, and `box_agent_update_failed` stays at zero.
- Staging live check (follow-up 4) passes.
- Revisit if an update ever breaks a sign-in or a turn, or if CLI or OS fixes become urgent (then build the re-fork).

## References

- docs/engineering/box-manager.md ("Template renewal before launch", "Building the Boat template")
- packages/box-provider-boat/src/provider.ts (`repairSystem`, `INSTALL_UNITS_SH`)
- docs/research/boat-dev.md (persistence: `/opt` and `/etc` changes are kept)
