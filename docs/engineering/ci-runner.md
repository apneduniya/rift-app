# CI runner

CI (`ci.yml`, `e2e.yml`) runs on the team's own GitHub Actions runner, not GitHub's (Adarsh, 2026-11-05: Actions billing stopped every job, and the team already has the compute). The workflows are unchanged apart from `runs-on: [self-hosted, otie]`, so PR checks, branch protection and the merge gate in `workflow.md` work as before, for everyone's PRs.

## Where it runs

- **Host:** Adarsh's own personal VPS (Contabo, 4 vCPU, 8 GB), not a team or company machine, runner `otie-vps-1`, labels `self-hosted, Linux, X64, otie`, registered to `apneduniya/rift-app` only.
- **User:** `ci`. It has no sudo, isn't in the `docker` or `adarsh` groups, and can't read `/home/adarsh` (750), where the personal tools and the review bot live. Why it's built this way: ADR-0036.
- **Network:** CI runs every PR's code, so `ci` gets its own egress rules (`deploy/ci/ci-egress`, installed as `/usr/local/sbin/ci-egress` and run at boot by `ci-egress.service`). iptables owner-match on `ci`'s uid:
  - **Allowed:** DNS, CI's own loopback ports (3100–3119, 4600–4899, 55440–55449, and 32768–60999 apart from cloudflared's 46107) and the internet.
  - **Rejected:** every other local port (T3, the model proxy, ssh, …), the box's own public IP, and the tailnet.
  - **If you add a personal service:** one that listens on loopback inside 32768–60999 needs adding to `PERSONAL_IN_RANGE`.
- **Between jobs:**
  - **Runner hook:** `deploy/ci/job-started.sh` runs before every job (`ACTIONS_RUNNER_HOOK_JOB_STARTED` in the runner's `.env`). It removes Testcontainers' containers and stops anything a job started in `ci`'s systemd session.
  - **Workflow cleanup:** `check` and `evals` also remove their test containers in an `if: always()` last step.
- **Docker:** rootless, for `ci` only (`/run/user/1002/docker.sock`). `ci` has 200,000 sub-ids (`/etc/subuid` and `/etc/subgid`: `ci:1000000:200000`), because the box isolation test makes members' users in 70000–79999 (`apps/box/deploy/isolation/rift-userctl`), and the default 65,536 can't map them. Changing the range needs a restart of `ci`'s Docker (`systemctl --user restart docker` as `ci`, with `XDG_RUNTIME_DIR=/run/user/1002`), and then `docker system prune -af`: images stored under the old range keep file owners from that range, so for example `useradd` can't open `/etc/gshadow` until they are rebuilt or pulled again. Testcontainers and the e2e scripts use it through the runner's `.env`: `DOCKER_HOST`, `XDG_RUNTIME_DIR`, `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE`, and `TESTCONTAINERS_RYUK_DISABLED=true`, because Ryuk can't mount a rootless socket.
- **Playwright's system libraries** are installed once as root (`npx playwright@<version> install-deps chromium`), so the workflows pass `--with-deps` only on a GitHub-hosted runner. When Playwright is bumped, run it again with the new version.
- **Service:** `actions.runner.apneduniya-rift-app.otie-vps-1.service` (systemd, runs as `ci`, starts at boot; `loginctl enable-linger ci` keeps rootless Docker up).

## Capacity

One runner, so jobs queue one at a time. Within the check job, `pnpm test` runs two packages at a time (`TURBO_CONCURRENCY: 2` in `ci.yml`): each starts its own Testcontainers Postgres and runs every migration, and up to ten at once on 4 cores left one failing its health check (2026-11-05). A push runs check, secrets, both e2e suites and evals, about 25–35 minutes in all. The e2e suites use fixed ports (55440, 55441, 3102), so they must not run side by side on one host. Add a second runner only with its own ports (`VISUAL_PG_PORT`, `VISUAL_WEB_PORT`, `VISUAL_PG_NAME`) or on another machine.

## Installing the rules (from a checkout, as root on the VPS)

```bash
install -m 755 deploy/ci/ci-egress /usr/local/sbin/ci-egress
install -m 644 deploy/ci/ci-egress.service /etc/systemd/system/ci-egress.service
systemctl daemon-reload && systemctl enable --now ci-egress.service
install -o ci -g ci -m 755 -D deploy/ci/job-started.sh /home/ci/hooks/job-started.sh
```

## Operating it

```bash
ssh contabo 'systemctl status actions.runner.apneduniya-rift-app.otie-vps-1.service'   # running?
ssh contabo 'sudo journalctl -u actions.runner.apneduniya-rift-app.otie-vps-1.service -n 50'
gh api repos/apneduniya/rift-app/actions/runners --jq '.runners[]|"\(.name) \(.status)"'
ssh contabo 'sudo -iu ci env XDG_RUNTIME_DIR=/run/user/1002 DOCKER_HOST=unix:///run/user/1002/docker.sock docker system prune -af'   # disk filling up
```

- **Re-register** (a new token from Settings → Actions → Runners, or `gh api -X POST repos/apneduniya/rift-app/actions/runners/registration-token`): `cd /home/ci/actions-runner && ./config.sh --replace --name otie-vps-1 --labels otie --url https://github.com/apneduniya/rift-app --token <token>` as `ci`. Pass the token through a file, never on a shared command line.
- **Fall back to GitHub's runners:** set `runs-on` back to `ubuntu-latest` in both workflows. `--with-deps` then switches itself back on.
- **Never** let it run PRs from forks. The repo is private, so it doesn't today. If the repo goes public, require approval for outside contributors first.
