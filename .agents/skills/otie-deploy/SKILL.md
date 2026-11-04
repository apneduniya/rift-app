---
name: otie-deploy
description: Deploy rift-app's launch branch to staging (the EC2 server, then the Vercel portal), check it, and roll back if needed. Use when asked to deploy, ship, or check what is live on app.heyotie.com.
---

# Deploy staging

Needs Adarsh's OK for each deploy. Runs from a machine with the Otie CLI profiles (`source .dev/profiles.sh` gives `aws-otie` and `vercel-otie`). Details: `deploy/staging/README.md` and `deploy/staging/vercel.md`.

## 0. What's live?

```bash
aws-otie sts get-caller-identity   # expired? `aws-otie sso login --no-browser --use-device-code`; Adarsh approves the code himself
IID=$(aws-otie ec2 describe-instances --region ap-southeast-1 --filters Name=tag:Name,Values=rift-test-vm \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
# run a command on the server through SSM (send-command, then get-command-invocation):
#   cd /opt/otie/rift-app && git log -1 --oneline && grep ^OTIE_ /etc/otie/deployed.env
vercel-otie ls otie-portal         # portal deployments; deploy age vs the last web commit
```

The server and the portal can be on different commits. Compare both with `origin/launch`.

## 1. Server first (it runs the migrations)

Over SSM, as root: `cd /opt/otie/rift-app && git pull && deploy/staging/deploy.sh`. It builds images tagged with the commit, runs migrations, brings the stack up, and waits for health checks. Then `docker ps` should show every `otie-*` container healthy.

## 2. Then the portal

From a clean checkout of the same commit: `vercel-otie deploy --prod --yes`. `.vercelignore` keeps `.dev` and local secrets out of the upload. Check whether the change added an env var the portal reads. If it did, run `deploy/staging/vercel-env.sh` first.

## 3. Check

- `curl -s -o /dev/null -w '%{http_code}' https://app.heyotie.com/<new route>`
- The new worker workflows are running: in Postgres, `dbos.workflow_status` grouped by `name`, `status` for the last hour.
- No new errors in CloudWatch `/otie/staging/{worker,gateway,toolhost,vault}` or Vercel logs.
- Say what you checked and what you couldn't (e.g. a real WhatsApp delivery).

## 4. Roll back

Server, from the checkout. Read the tag as root, and stop if it's empty: an empty `OTIE_TAG` makes `deploy.sh` redeploy `HEAD`, the build you're leaving.

```bash
sudo sh -c 't=$(sed -n "s/^OTIE_PREVIOUS_TAG=//p" /etc/otie/deployed.env); [ -n "$t" ] || { echo "no previous tag"; exit 1; }; OTIE_TAG=$t deploy/staging/deploy.sh --skip-build'
```

Migrations are expand-then-contract, so the older code runs on the newer schema. Portal: `vercel-otie rollback` or redeploy the previous deployment. Then open an issue.

Never `docker compose down -v` on the server: it deletes the database.
