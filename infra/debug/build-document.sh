#!/usr/bin/env bash
# Builds the OtieDebugQuery SSM Command document from otie-debug-query.sql (embedded as base64, so
# the SQL needs no escaping), for `aws ssm create-document` / `update-document`. See README.md.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
b64=$(base64 -w0 "$here/otie-debug-query.sql")
python3 - "$b64" <<'PY'
import json, sys
b64 = sys.argv[1]
print(json.dumps({
  "schemaVersion": "2.2",
  "description": "Otie debug lookup (read-only, metadata only, ADR-0013): one account's family, box, plans, apps, recent turns, outbox and browser tasks. Fixed queries in a read-only transaction; no message text, mail content or tokens.",
  "parameters": {
    "Who": {"type": "String", "description": "User id, WhatsApp number (digits, optional +) or sign-in email",
            "allowedPattern": "^([0-9a-fA-F-]{36}|\\+?[0-9]{8,15}|[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190})$"},
    "Check": {"type": "String", "default": "all",
              "allowedValues": ["all", "account", "box", "plans", "apps", "turns", "outbox", "browser"]}
  },
  "mainSteps": [{"action": "aws:runShellScript", "name": "query", "inputs": {"timeoutSeconds": "60", "runCommand": [
    f"echo {b64} | base64 -d | docker exec -i otie-postgres psql -U rift -d rift -X -A -F ' | ' -v who='{{{{ Who }}}}' -v check='{{{{ Check }}}}'"
  ]}}]
}, indent=1))
PY
