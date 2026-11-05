#!/bin/bash
# Runner hook (ACTIONS_RUNNER_HOOK_JOB_STARTED, docs/engineering/ci-runner.md): before each job,
# remove what an earlier job may have left on this long-lived host. One job runs at a time.
export XDG_RUNTIME_DIR=/run/user/1002 DOCKER_HOST=unix:///run/user/1002/docker.sock
# Testcontainers' containers from a cancelled, failed or timed-out run (Ryuk is off).
docker ps -aq --filter label=org.testcontainers=true | xargs -r docker rm -f >/dev/null 2>&1
# Anything a job started in ci's own systemd session (systemd-run --user, user units): only
# rootless Docker and the session's own services may live there between jobs.
for u in $(systemctl --user list-units --type=service,scope --state=running --plain --no-legend | awk '{print $1}'); do
  case "$u" in docker.service|dbus.service|dbus-broker.service|init.scope) ;; *) systemctl --user stop "$u" 2>/dev/null ;; esac
done
exit 0
