#!/bin/bash
# Runner hook (ACTIONS_RUNNER_HOOK_JOB_STARTED, docs/engineering/ci-runner.md): before each job,
# remove what an earlier job may have left on this long-lived host. One job runs at a time.
# Installed root-owned (/usr/local/lib/ci/job-started.sh), so a job can't rewrite it. Best effort:
# a job runs as ci, and ci owns the runner's own files (ADR-0036, "Accepted risks").
# The runner runs it with `bash -e`; a unit already gone or a process already exited is fine.
set +e
export XDG_RUNTIME_DIR=/run/user/1002 DOCKER_HOST=unix:///run/user/1002/docker.sock
# Every container: only CI uses ci's rootless Docker, one job at a time (Testcontainers' from a
# cancelled run, Ryuk being off, and anything a job started with --restart=always).
docker ps -aq | xargs -r docker rm -f >/dev/null 2>&1
# Anything a job started in ci's own systemd session (systemd-run --user, user units, timers,
# sockets, paths): only rootless Docker and the session's own services may live there.
for u in $(systemctl --user list-units --type=service,scope,timer,socket,path --all --plain --no-legend | awk '{print $1}'); do
  case "$u" in
    docker.service | docker.socket | dbus.service | dbus.socket | dbus-broker.service | init.scope) ;;
    *.timer | *.socket | *.path | *.service | *.scope) systemctl --user stop "$u" 2>/dev/null ;;
  esac
done
# Units a job installed or enabled: only rootless Docker's own files stay.
units=/home/ci/.config/systemd/user
find "$units" -mindepth 1 \( -type f -o -type l \) ! -name docker.service ! -name docker.socket -delete 2>/dev/null
find "$units" -mindepth 1 -type d -empty -delete 2>/dev/null
systemctl --user daemon-reload
# Processes an earlier job left in the runner's own cgroup (setsid, no RUNNER_TRACKING_ID): at
# job start only the runner's chain to this hook lives there, so everything else goes.
keep=" "
p=$$
while [ "$p" -gt 1 ]; do
  keep+="$p "
  p=$(awk '{print $4}' "/proc/$p/stat" 2>/dev/null) || break
done
cg=$(sed -n 's/^0:://p' /proc/$$/cgroup)
for pid in $(cat "/sys/fs/cgroup$cg/cgroup.procs" 2>/dev/null); do
  case "$keep" in *" $pid "*) ;; *) kill -9 "$pid" 2>/dev/null ;; esac
done
exit 0
