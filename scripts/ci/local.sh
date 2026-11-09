#!/usr/bin/env bash
# Local CI (docs/engineering/workflow.md, "CI"). GitHub Actions is off, so this runs what ci.yml and
# e2e.yml ran, on a clean checkout of a PR's head, and posts each job's result on that commit as a
# status (`local/check`, `local/secrets`, and with --full `local/e2e (visual)`, `local/e2e (vault)`,
# `local/evals`). It runs the PR's code on this machine: team PRs only, read anyone else's diff first.
#
#   scripts/ci/local.sh 54            # PR #54: check + secrets
#   scripts/ci/local.sh 54 --full     # plus both e2e suites and the evals (Docker, ~15 minutes)
#   scripts/ci/local.sh HEAD --no-post   # this checkout's commit, nothing posted
#
# Needs Node 24, pnpm, gh (signed in) and a running Docker. On a Mac with OrbStack the Docker socket
# is taken from the current docker context (Testcontainers ignores contexts).
set -uo pipefail

usage() { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
[ $# -ge 1 ] || usage
target=$1
shift
full=0 post=1
for a in "$@"; do
  case "$a" in
    --full) full=1 ;;
    --no-post) post=0 ;;
    *) usage ;;
  esac
done

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root" || exit 1
git_dir=$(cd "$(git rev-parse --git-common-dir)" && pwd)
git fetch -q origin launch || exit 1

# What to check: a PR's head (fetched, so it needn't be checked out here) or any ref.
if [[ "$target" =~ ^[0-9]+$ ]]; then
  git fetch -q origin "pull/$target/head" || exit 1
  sha=$(gh pr view "$target" --json headRefOid -q .headRefOid) || exit 1
  base=$(gh pr view "$target" --json baseRefName -q .baseRefName) || exit 1
  git fetch -q origin "$base" || exit 1
  base_sha=$(git merge-base "origin/$base" "$sha") || exit 1
else
  sha=$(git rev-parse --verify "$target^{commit}") || exit 1
  base_sha=$(git merge-base origin/launch "$sha") || exit 1
fi
# No base means gitleaks would scan nothing and pass.
[ -n "$base_sha" ] || { echo "No merge base for $sha." >&2; exit 1; }
short=${sha:0:12}

# The toolchain: no bun shim ahead of pnpm (check:licences breaks under it), Docker on the current
# context's socket (OrbStack's; turbo.json passes it through to the tests), and no Turborepo cache
# hits: its cache is shared by every worktree, and CI means the tests ran. Testcontainers' Ryuk
# removes each test session's containers; it mounts the socket as the Docker VM sees it.
PATH=$(printf '%s' "$PATH" | tr ':' '\n' | grep -v '/\.bun/' | paste -sd: -)
if [ -z "${DOCKER_HOST:-}" ]; then
  DOCKER_HOST=$(docker context inspect -f '{{.Endpoints.docker.Host}}' 2>/dev/null || true)
  [ -n "$DOCKER_HOST" ] || unset DOCKER_HOST
fi
export PATH DOCKER_HOST TURBO_FORCE=true \
  TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=${TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE:-/var/run/docker.sock} \
  TURBO_CONCURRENCY=${TURBO_CONCURRENCY:-3}
docker info >/dev/null 2>&1 || { echo "Docker isn't running (start OrbStack)." >&2; exit 1; }

# One run at a time on a machine: the e2e suites use fixed ports. An flock on the lock file, held
# through fd 9 for the life of this run and anything it leaves running; the system releases it
# when they exit, crashed or not, so there's no stale lock to take over. perl's flock where the
# flock command is missing (macOS).
lock=${TMPDIR:-/tmp}/otie-ci.lock
exec 9>"$lock"
take_lock() { # 1 = don't wait
  if command -v flock >/dev/null; then
    if [ "$1" = 1 ]; then flock -n 9; else flock 9; fi
  else perl -MFcntl=:flock -e 'open(my $f, ">&=", 9) or die; flock($f, LOCK_EX | ($ARGV[0] ? LOCK_NB : 0)) or exit 1' "$1"; fi
}
if ! take_lock 1; then
  echo "Waiting for the local CI run already going…" >&2
  take_lock 0 || exit 1
fi

# A clean checkout, so nothing uncommitted here gets into the result.
work=${OTIE_CI_DIR:-${TMPDIR:-/tmp}/otie-ci}/$short
logs=$work-logs
rm -rf "$logs" && mkdir -p "$logs"
git worktree remove --force "$work" 2>/dev/null
git worktree add -q --detach "$work" "$sha" || exit 1
jobs=() settled=" "
cleanup() {
  # A run stopped part-way (Ctrl-C, a crash) doesn't leave its statuses pending for ever.
  for j in "${jobs[@]}"; do
    case "$settled" in *" $j "*) ;; *) status "$j" error "interrupted on $(hostname -s)" ;; esac
  done
  git -C "$repo_root" worktree remove --force "$work" 2>/dev/null
}
trap cleanup EXIT
trap 'exit 130' INT TERM

status() { # context state description
  [ "$post" = 1 ] || return 0
  gh api -X POST "repos/{owner}/{repo}/statuses/$sha" -f context="local/$1" -f state="$2" \
    -f description="${3:0:140}" >/dev/null || echo "  (couldn't post local/$1)" >&2
}

jobs=(check secrets)
[ "$full" = 1 ] && jobs+=("e2e (visual)" "e2e (vault)" evals)
for j in "${jobs[@]}"; do status "$j" pending "running on $(hostname -s)"; done

# The same steps as ci.yml and e2e.yml.
run_job() {
  case "$1" in
    check)
      pnpm --filter @rift/browser-runner exec playwright install chromium &&
        pnpm lint && pnpm format:check && pnpm check:licences && pnpm typecheck && pnpm test &&
        pnpm turbo run build --output-logs=errors-only
      ;;
    secrets)
      # gitleaks over the PR's commits, like gitleaks-action, from its image (nothing to install).
      # The repo's shared git dir, not the worktree: a worktree's .git only points to it.
      docker run --rm -v "$git_dir:/repo:ro" zricethezav/gitleaks:v8.28.0 git /repo \
        --log-opts="$base_sha..$sha" --redact --no-banner
      ;;
    "e2e (visual)") VISUAL_OUT=$logs/visual pnpm e2e:visual ;;
    "e2e (vault)") pnpm e2e:vault ;;
    evals) pnpm evals ;;
  esac
}

cd "$work" || exit 1
echo "Local CI on ${short} (logs in $logs)"
failed=0
if ! pnpm install --frozen-lockfile >"$logs/install.log" 2>&1; then
  for j in "${jobs[@]}"; do status "$j" error "pnpm install failed on $(hostname -s)"; done
  settled=" ${jobs[*]} "
  echo "  install   FAILED (see $logs/install.log)"
  exit 1
fi
for j in "${jobs[@]}"; do
  log="$logs/${j//[ ()]/}.log"
  start=$SECONDS
  if run_job "$j" >"$log" 2>&1; then
    state=success
  else
    state=failure
    failed=1
  fi
  took=$((SECONDS - start))
  status "$j" "$state" "$state on $(hostname -s) in ${took}s"
  settled+="$j "
  printf '  %-13s %s (%ss, %s)\n' "$j" "$state" "$took" "$log"
done
exit "$failed"
