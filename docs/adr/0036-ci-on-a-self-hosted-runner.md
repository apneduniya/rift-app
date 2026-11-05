# ADR-0036: Run CI on a self-hosted runner on Adarsh's own VPS, isolated from the rest of the box

- **Status:** Accepted (Adarsh, 2026-11-05: "runner on vps for now")
- **Date:** 2026-11-05
- **Deciders:** Adarsh
- **Notion record:** to be logged
- **Related:** `docs/engineering/ci-runner.md`, `docs/engineering/workflow.md` (merge gate), PR #48

## Context

On 2026-11-05 GitHub stopped starting Actions jobs on `apneduniya/rift-app`: "recent account payments have failed or your spending limit needs to be increased". Every PR showed red without running. The team already has compute: Adarsh's own personal VPS (Contabo, 4 vCPU, 8 GB). That machine also holds his personal tools (WhatsApp archive, mail and Google tokens, the butler, the review bot, T3) and is on his tailnet. CI runs every PR's code, plus whatever `pnpm install` brings in.

## Decision drivers

1. Checks must keep running for every PR, so the merge gate means something.
2. CI code must not reach Adarsh's personal data or services on the same box.
3. Nothing should change for authors: same workflows, same checks.
4. Cheap, and easy to undo.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| A. Fix billing, stay on GitHub's runners | No new infra | Ongoing cost; billing can stop CI again |
| B. Run `pnpm check` by hand on a laptop before merging | No infra | No PR checks, Saad's PRs unchecked, the laptop sleeps |
| C. Self-hosted runner on the VPS, isolated (chosen) | Free, always on, same workflows and checks | One shared box: isolation has to be built and kept; one job at a time |
| D. Self-hosted runner on a separate small VM | Cleanest isolation | Another machine to pay for and run |

## Decision

Option C, for now. Option D stays the next step if the shared box becomes a problem.

- **Runner:** `otie-vps-1`, labels `self-hosted, otie`, registered to this repo only. Every job in `ci.yml` and `e2e.yml` has `runs-on: [self-hosted, otie]`.
- **User:** `ci`. No sudo, not in the `docker` or `adarsh` groups. `/home/adarsh` is 750.
- **Docker:** rootless, for `ci` only, with 200,000 sub-ids for the box isolation test. Containers can't reach the host's loopback (rootless default).
- **Network** (`/usr/local/sbin/ci-egress`, `ci-egress.service`): iptables owner-match rules for `ci`'s uid and its sub-uid range (read from `/etc/subuid`). They allow DNS, CI's own loopback ports (3100–3119, 4600–4999, 55440–55449, and the ephemeral range 32768–60999 apart from cloudflared's 46107) and the public internet. They reject every other local port, the box's own public IP (it goes over lo), Adarsh's own Docker bridges (`docker0`, `br-*`) and the tailnet (refused before the loopback ports, since the box's own tailnet address goes over lo; tailscaled's local API, which would dial peers as root, is closed to `ci` by a directory ACL) (`tailscale0`, 100.64.0.0/10, fd7a:115c:a1e0::/48). The new rules are built in a spare chain and swapped in, so they are never open in between, and the runner and `ci`'s user manager (rootless Docker) require them, so nothing of `ci`'s starts before them at boot.
- **Between jobs (best effort):** a root-owned runner hook (`ACTIONS_RUNNER_HOOK_JOB_STARTED`) removes Testcontainers' containers, stops the units a job added to `ci`'s systemd session (timers, sockets and paths included), and kills processes left in the runner's cgroup. The `check` and `evals` jobs also remove their test containers in an `if: always()` last step.
- **Not run:** PRs from forks. The repo is private. If that changes, require approval for outside contributors first.

## Consequences

- Positive: CI runs again at no cost, with the same checks, for everyone's PRs.
- Accepted risks:
  - It's one box. Isolation is user, file, rootless Docker and egress rules, not a separate machine.
  - A new personal service that listens on a loopback port inside 32768–60999 is reachable by CI until it's added to `PERSONAL_IN_RANGE` in `ci-egress`, or moved outside that range.
  - Jobs queue one at a time, about 25–35 minutes per push.
  - Jobs are not isolated from later jobs. A job runs as `ci`, which owns the runner's program files, so a malicious PR could leave something behind for the next PR's job. Today only Adarsh and Saad open PRs. An ephemeral runner (`--ephemeral` with a supervisor) or option D removes this.
- Follow-ups (Adarsh): consider option D (its own VM) if CI load or the shared box becomes a problem, and a second runner for capacity.

## Validation

- Probed as `ci` on 2026-11-05:
  - T3 (3773), the model proxy (8317), other personal loopback ports, ssh and cloudflared are closed, also as sub-uids 1000001 and 1199999, and personal containers by bridge IP (CLIProxy, llm-gateway) are refused (2026-11-06); `ci`'s own rootless containers answer on fixed and ephemeral ports; the box's own tailnet listeners are refused, and `tailscale nc` to a tailnet peer, which reached it before the ACL, is refused;
  - the Tailscale IP and the public IP's 3773 are closed;
  - GitHub, DNS and a Testcontainers-style mapped port are open.
- PR #48's checks passed on the runner.
- Revisit if CI ever needs a port the rules refuse, or a personal service shows up in the ranges CI may use.
