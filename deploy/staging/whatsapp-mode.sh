#!/usr/bin/env bash
# Switch staging between the WhatsApp simulator and real WhatsApp in one go, from your machine:
#
#   deploy/staging/whatsapp-mode.sh status
#   deploy/staging/whatsapp-mode.sh sim        # simulator: fictional +999 people, no phone needed
#   deploy/staging/whatsapp-mode.sh whatsapp   # the real Otie number (Baileys)
#
# It sets what the server reads in Parameter Store and what the portal reads on Vercel, then
# redeploys both. Nothing else changes: the simulator's chats stay in its volume for next time, and
# the real number's pairing stays in the database.
#
#   AWS=aws-otie VERCEL="vercel-otie --scope <team>" deploy/staging/whatsapp-mode.sh sim
#
# AWS and VERCEL pick the CLIs (default `aws` and `vercel`, logged in to the staging account and
# the portal's team). The server is the running instance named $STAGING_NAME (rift-test-vm) unless
# STAGING_INSTANCE_ID is set. The real number lives in /rift/nonprod/WA_REAL_NUMBER; the first
# switch to `sim` saves it there.
set -euo pipefail
mode=${1:-status}
read -r -a aws <<<"${AWS:-aws}"
read -r -a vercel <<<"${VERCEL:-vercel}"
REGION=${AWS_REGION:-ap-southeast-1}
P=/rift/nonprod
SIM_NUMBER=+99900000000
SIM_URL=http://localhost:4800

get() { "${aws[@]}" ssm get-parameter --region "$REGION" --name "$P/$1" --query Parameter.Value --output text 2>/dev/null || true; }
put() { "${aws[@]}" ssm put-parameter --region "$REGION" --overwrite --type String --name "$P/$1" --value "$2" >/dev/null; }
drop() { "${aws[@]}" ssm delete-parameter --region "$REGION" --name "$P/$1" >/dev/null 2>&1 || true; }
venv() { # name value|"" : set (or remove) a portal variable for production
  "${vercel[@]}" env rm "$1" production --yes </dev/null >/dev/null 2>&1 || true
  [ -z "$2" ] || printf %s "$2" | "${vercel[@]}" env add "$1" production >/dev/null 2>&1
}

driver=$(get WA_DRIVER)
number=$(get RIFT_WHATSAPP_NUMBER)
echo "whatsapp-mode: staging is on ${driver:-baileys} (Otie is ${number:-unset})"
case $mode in
  status) exit 0 ;;
  sim)
    case $number in +999*) ;; ?*) put WA_REAL_NUMBER "$number" ;; esac
    put WA_DRIVER sim
    put RIFT_WHATSAPP_NUMBER "$SIM_NUMBER"
    put RIFT_WA_SIM_URL "$SIM_URL"
    venv RIFT_WHATSAPP_NUMBER "$SIM_NUMBER"
    venv RIFT_WA_SIM_URL "$SIM_URL"
    ;;
  whatsapp)
    real=$(get WA_REAL_NUMBER)
    [ -n "$real" ] || { echo "whatsapp-mode: set $P/WA_REAL_NUMBER to Otie's real number first" >&2; exit 1; }
    [ -n "$(get WA_ALLOWED_SENDERS)" ] || [ "$(get WA_OPEN)" = 1 ] ||
      { echo "whatsapp-mode: real WhatsApp needs $P/WA_ALLOWED_SENDERS (the testers' numbers)" >&2; exit 1; }
    put WA_DRIVER baileys
    put RIFT_WHATSAPP_NUMBER "$real"
    drop RIFT_WA_SIM_URL
    venv RIFT_WHATSAPP_NUMBER "$real"
    venv RIFT_WA_SIM_URL ""
    ;;
  *) echo "usage: $0 status|sim|whatsapp" >&2; exit 2 ;;
esac

# The server: pull, then deploy.sh (it starts or removes the simulator with the driver).
id=${STAGING_INSTANCE_ID:-$("${aws[@]}" ec2 describe-instances --region "$REGION" \
  --filters "Name=tag:Name,Values=${STAGING_NAME:-rift-test-vm}" Name=instance-state-name,Values=running \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)}
cmd=$("${aws[@]}" ssm send-command --region "$REGION" --instance-ids "$id" --document-name AWS-RunShellScript \
  --timeout-seconds 3000 --parameters 'executionTimeout=["3000"],commands=["export HOME=/root; cd /opt/otie/rift-app && git pull -q --ff-only origin $(git branch --show-current) && deploy/staging/deploy.sh > /var/log/otie-deploy.log 2>&1; rc=$?; tail -3 /var/log/otie-deploy.log; exit $rc"]' \
  --query Command.CommandId --output text)
echo "whatsapp-mode: deploying the server ($id)…"
until s=$("${aws[@]}" ssm get-command-invocation --region "$REGION" --command-id "$cmd" --instance-id "$id" \
  --query Status --output text 2>/dev/null) && [ "$s" != Pending ] && [ "$s" != InProgress ] && [ "$s" != Delayed ]; do
  sleep 15
done
"${aws[@]}" ssm get-command-invocation --region "$REGION" --command-id "$cmd" --instance-id "$id" \
  --query StandardOutputContent --output text
[ "$s" = Success ] || { echo "whatsapp-mode: the server deploy failed ($s); see /var/log/otie-deploy.log" >&2; exit 1; }

# The portal: rebuild the current production deployment with the new variables.
url=$("${vercel[@]}" ls --prod 2>/dev/null </dev/null | grep -o -m1 -E 'https://[a-z0-9.-]+\.vercel\.app' || true)
[ -n "$url" ] || { echo "whatsapp-mode: no production deployment found on Vercel; redeploy the portal by hand" >&2; exit 1; }
"${vercel[@]}" redeploy "$url" --environment production </dev/null >/dev/null 2>&1
echo "whatsapp-mode: staging is on $mode"
