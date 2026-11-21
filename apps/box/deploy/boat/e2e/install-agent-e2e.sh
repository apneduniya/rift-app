#!/usr/bin/env bash
# The box agent's root installer (ADR-0037) run through its real paths as root, in a throwaway
# container: update, rollback, a tokenless install and its promotion, recovery after an interrupted
# update, the old-template backup. Needs Docker; not in `pnpm check` (like e2e:vault).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
docker run --rm \
  -v "$here/../install-agent.sh:/opt/test/install-agent.sh:ro" \
  -v "$here/install-agent-cases.sh:/opt/test/cases.sh:ro" \
  node:24-bookworm-slim bash /opt/test/cases.sh
