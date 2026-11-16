#!/usr/bin/env bash
# Local CI (docs/engineering/workflow.md, "CI"). GitHub Actions is off, so this runs what ci.yml and
# e2e.yml ran, on a clean checkout of a PR's head, and posts each job's result on that commit as a
# status (`local/check`, `local/secrets`, and with --full `local/e2e (visual)`, `local/e2e (vault)`,
# `local/evals`). It runs the PR's code on this machine: team PRs only, read anyone else's diff first.
#
#   scripts/ci/local.sh 54            # PR #54: check + secrets
#   scripts/ci/local.sh 54 --full     # plus all browser suites and evals (Docker)
#   scripts/ci/local.sh HEAD --no-post   # this checkout's commit, nothing posted
#
# Needs Node 24, pnpm, gh (signed in) and a running Docker. On a Mac with OrbStack the Docker socket
# is taken from the current docker context (Testcontainers ignores contexts).
set -uo pipefail
# Bash reads scripts incrementally. Keep an active run stable if its checkout changes.
if [ "${OTIE_CI_RUNNER_SNAPSHOT:-}" != "$0" ] ||
  [[ "$0" != "${TMPDIR:-/tmp}"/otie-ci-runner.*/local.sh ]]; then
  runner_snapshot=$(mktemp -d "${TMPDIR:-/tmp}/otie-ci-runner.XXXXXX") || exit 1
  trap 'rm -rf "$runner_snapshot"' EXIT
  cp "$0" "$runner_snapshot/local.sh" &&
    cp "$(dirname "$0")/timing.mjs" "$runner_snapshot/timing.mjs" || exit 1
  export OTIE_CI_RUNNER_SNAPSHOT="$runner_snapshot/local.sh"
  exec bash "$OTIE_CI_RUNNER_SNAPSHOT" "$@"
fi
runner_snapshot=$(dirname "$0")
trap 'rm -rf "$runner_snapshot"' EXIT
started_at=$(node -p 'Date.now()')
setup_started=$SECONDS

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
  base=launch
  sha=$(git rev-parse --verify "$target^{commit}") || exit 1
  base_sha=$(git merge-base origin/launch "$sha") || exit 1
fi
# No base means gitleaks would scan nothing and pass.
[ -n "$base_sha" ] || { echo "No merge base for $sha." >&2; exit 1; }
short=${sha:0:12}
timer=$(dirname "$0")/timing.mjs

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
resolve_seconds=$((SECONDS - setup_started))
queue_started=$SECONDS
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
queue_seconds=$((SECONDS - queue_started))
checkout_started=$SECONDS

# A clean checkout, so nothing uncommitted here gets into the result.
work=${OTIE_CI_DIR:-${TMPDIR:-/tmp}/otie-ci}/$short
logs=$work-logs
rm -rf "$logs" && mkdir -p "$logs"
git worktree remove --force "$work" 2>/dev/null
git worktree add -q --detach "$work" "$sha" || exit 1
timings=$logs/timings.json
node "$timer" init "$timings" "$sha" "$started_at" || exit 1
node "$timer" record "$timings" setup resolve "$resolve_seconds" || exit 1
node "$timer" record "$timings" setup queue "$queue_seconds" || exit 1
node "$timer" record "$timings" setup checkout "$((SECONDS - checkout_started))" || exit 1
jobs=() settled=" "
cleanup() {
  # A run stopped part-way (Ctrl-C, a crash) doesn't leave its statuses pending for ever.
  for j in "${jobs[@]}"; do
    case "$settled" in *" $j "*) ;; *) status "$j" error "interrupted on $(hostname -s)" || true ;; esac
  done
  if [ "${gate_settled:-0}" = 0 ]; then status merge-gate error "run interrupted or setup failed" || true; fi
  node "$timer" finish "$timings" "${final_state:-error}"
  git -C "$repo_root" worktree remove --force "$work" 2>/dev/null
}
trap 'cleanup; rm -rf "$runner_snapshot"' EXIT
trap 'exit 130' INT TERM

status() { # context state description
  [ "$post" = 1 ] || return 0
  gh api -X POST "repos/{owner}/{repo}/statuses/$sha" -f context="local/$1" -f state="$2" \
    -f description="${3:0:140}" >/dev/null || { echo "  (couldn't post local/$1)" >&2; final_state=error; return 1; }
}

gate_settled=0
status merge-gate pending "validating this head" || exit 1
# Only documentation is exempt. Empty diffs and unknown/config paths require full validation.
git diff --no-renames --name-only -z "$base_sha" "$sha" > "$logs/changed-paths" || exit 1
needs_full=1
if node --input-type=module - "$logs/changed-paths" <<'JS'
import { readFileSync } from 'node:fs';
const paths = readFileSync(process.argv[2], 'utf8').split('\0').filter(Boolean);
process.exit(paths.length > 0 && paths.every(p => p.startsWith('docs/') || p === 'README.md') ? 0 : 1);
JS
then needs_full=0; fi
jobs=(check secrets)
[ "$full" = 1 ] && jobs+=("e2e (visual)" "e2e (vault)" evals)
for j in "${jobs[@]}"; do status "$j" pending "running on $(hostname -s)" || exit 1; done
measure() { node "$timer" run "$timings" step "$@"; }

# The same steps as ci.yml and e2e.yml.
run_job() {
  case "$1" in
    check)
      measure browsers pnpm --filter @rift/browser-runner exec playwright install chromium &&
        measure ci-regressions pnpm check:ci &&
        measure browser-selection node scripts/ci/browser-suites.mjs --verify &&
        measure lint pnpm lint && measure format pnpm format:check &&
        measure licences pnpm check:licences &&
        measure validation pnpm turbo run typecheck test build --output-logs=errors-only
      ;;
    secrets)
      # gitleaks over the PR's commits, like gitleaks-action, from its image (nothing to install).
      # The repo's shared git dir, not the worktree: a worktree's .git only points to it.
      docker run --rm -v "$git_dir:/repo:ro" zricethezav/gitleaks:v8.28.0 git /repo \
        --log-opts="$base_sha..$sha" --redact --no-banner
      ;;
    "e2e (visual)") CI_FULL_BROWSER=1 VISUAL_OUT=$logs/visual pnpm e2e:visual ;;
    "e2e (vault)") CI_FULL_BROWSER=1 pnpm e2e:vault ;;
    evals) pnpm evals ;;
  esac
}

cd "$work" || exit 1
echo "Local CI on ${short} (logs in $logs)"
failed=0
if ! node "$timer" run "$timings" setup install pnpm install --frozen-lockfile >"$logs/install.log" 2>&1; then
  for j in "${jobs[@]}"; do status "$j" error "pnpm install failed on $(hostname -s)" || exit 1; done
  settled=" ${jobs[*]} "
  status merge-gate failure "dependency installation failed" || exit 1
  gate_settled=1 final_state=failure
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
  node "$timer" record "$timings" job "$j" "$took" || exit 1
  status "$j" "$state" "$state on $(hostname -s) in ${took}s" || exit 1
  settled+="$j "
  printf '  %-13s %s (%ss, %s)\n' "$j" "$state" "$took" "$log"
done
final_state=success
if [ "$failed" = 1 ]; then
  final_state=failure
  status merge-gate failure "one or more required jobs failed" || exit 1
elif [ "$needs_full" = 1 ] && [ "$full" = 0 ]; then
  final_state=partial
  status merge-gate pending "quick checks passed; run --full before merging" || exit 1
elif ! git fetch -q origin "$base" || ! git merge-base --is-ancestor "origin/$base" "$sha"; then
  failed=1 final_state=failure
  status merge-gate failure "update branch with current $base and rerun" || exit 1
else
  status merge-gate success "all required jobs passed on this head" || exit 1
fi
gate_settled=1
exit "$failed"
