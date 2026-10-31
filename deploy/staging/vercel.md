# The portal on Vercel: AWS and Vercel setup

> Status: **Draft** · 2026-10-27 · Owner: Adarsh · [ADR-0031](../../docs/adr/0031-portal-on-vercel.md). Nothing here has been run yet. Run it once, as a person with IAM, EC2, SSM and Vercel admin rights. Account id `111122223333` is a placeholder, and `<team-slug>` is the Vercel team's slug (the path in its dashboard URL). The project name `otie-portal` is the real one.

The portal (`apps/web`) runs on Vercel, in the team `<team-slug>` (Pro), as the project `otie-portal`, with functions in `sin1` (Singapore, beside the server). It is served on `app.heyotie.com` (`STAGING_WEB_HOST`) and `share.heyotie.com` (`STAGING_PAGES_HOST`). Everything else stays on the EC2 server: Postgres, vault, toolhost, gateway and worker. The portal reaches the server in two ways:

| What                                              | Where                              | Protected by                                                                                                                                         |
| ------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres, through PgBouncer                       | `<server IP>:6432`                 | TLS only, verify-full against a private CA; SCRAM; only `rift_app` (RLS, no BYPASSRLS) to `rift`, in PgBouncer's HBA and in Postgres's `pg_hba.conf` |
| Toolhost `/portal` (Approvals, Undo, Family Week) | `https://tools.heyotie.com/portal` | Caddy: `POST` only, 1 KiB body; toolhost: a portal-action token (HMAC with `PORTAL_ACTION_KEY`, one user and one row, 60 s)                          |

KMS: the portal assumes an IAM role with its Vercel OIDC token (`AWS_ROLE_ARN`). No static AWS key exists. The role may only `kms:GenerateDataKey` and `kms:Decrypt` on the two keys the portal uses: `BOX_SECRET_KMS_KEY_ID` (box secrets, `@rift/box-runtime`) and `SCHOOL_FEED_KMS_KEY_ID` (school calendar links, `apps/web/lib/school.ts`). Neither the WhatsApp nor the vault key is reachable from Vercel.

Use the Otie CLI profiles (`source .dev/profiles.sh`): `aws-otie` for `aws`, `vercel-otie` for `vercel`. The commands below are written with the wrappers.

## 1. The server's address

The certificate names the server's public IP, so that address must survive a stop and start: it must be the instance's Elastic IP. The repository never holds it. `db-tls.sh` and `vercel-env.sh` read it from the String parameter `/rift/nonprod/DB_PUBLIC_IP` (or `--ip` / `OTIE_DB_HOST`) and stop if it is missing. Create the parameter once, with the Elastic IP, then check it:

```bash
aws-otie ssm put-parameter --region ap-southeast-1 --type String --name /rift/nonprod/DB_PUBLIC_IP --value '<server IP>'
DB_IP=$(aws-otie ssm get-parameter --region ap-southeast-1 --name /rift/nonprod/DB_PUBLIC_IP --query Parameter.Value --output text)
aws-otie ec2 describe-addresses --region ap-southeast-1 --public-ips "$DB_IP" \
  --query 'Addresses[0].[AllocationId,InstanceId]' --output text
```

It should print an `eipalloc-…` id and `rift-test-vm`'s instance id. If it says the address is not found, it is the instance's ephemeral public IP: allocate and associate an Elastic IP first (README.md, "On AWS, once", step 1), then put the new address in the parameter.

## 2. Open port 6432

```bash
SG=$(aws-otie ec2 describe-instances --region ap-southeast-1 --filters Name=tag:Name,Values=rift-test-vm \
  --query 'Reservations[0].Instances[0].SecurityGroups[0].GroupId' --output text)
aws-otie ec2 authorize-security-group-ingress --region ap-southeast-1 --group-id "$SG" \
  --ip-permissions 'IpProtocol=tcp,FromPort=6432,ToPort=6432,IpRanges=[{CidrIp=0.0.0.0/0,Description="PgBouncer for the portal on Vercel (ADR-0031)"}]'
```

Open to the internet on purpose: Vercel functions have no fixed outbound addresses on our plan. Port 5432 stays closed: the host's old Postgres 16 holds `127.0.0.1:5432` and is not touched, and the compose Postgres is never published.

## 3. The database certificate

On your machine, with a folder outside the repository. It makes the CA once (`ca.key` stays in that folder; keep it offline), signs PgBouncer's certificate for the server's IP (`DB_PUBLIC_IP`) and `db.heyotie.com`, and writes `DB_TLS_KEY_B64` (SecureString) and `DB_TLS_CERT_B64` (String) to Parameter Store:

```bash
AWS_PROFILE=otie-nonprod deploy/staging/db-tls.sh ~/.otie/db-tls --put
```

The server certificate is valid for 2 years: rerun the same command to renew, then `deploy.sh --skip-build` on the server. `~/.otie/db-tls/ca.crt` is the portal's `DATABASE_CA_PEM` (step 6). `db.heyotie.com` is in the certificate for later; no DNS record is needed now.

Then deploy the server (`git pull && sudo deploy/staging/deploy.sh`, README.md). The first deploy with PgBouncer stops the stack once to move the `db` network to its fixed subnet, and removes the old `otie-web` container. Check from your machine:

```bash
psql "host=$DB_IP port=6432 dbname=rift user=rift_app sslmode=verify-full sslrootcert=$HOME/.otie/db-tls/ca.crt" -c 'select current_user'
psql "host=$DB_IP port=6432 dbname=rift user=rift sslmode=verify-full sslrootcert=$HOME/.otie/db-tls/ca.crt"   # must be refused
```

## 4. The OIDC provider and the role

Vercel's issuer in team mode (the default for new projects; check Project → Settings → Security → "Secure backend access with OIDC federation": Team) is `https://oidc.vercel.com/<team-slug>`. The token's audience is `https://vercel.com/<team-slug>`, and its subject `owner:<team>:project:<project>:environment:<environment>`.

```bash
aws-otie iam create-open-id-connect-provider \
  --url https://oidc.vercel.com/<team-slug> \
  --client-id-list https://vercel.com/<team-slug>
```

The trust policy allows Production deployments of `otie-portal` only. Preview deployments get no role, and no database variables either (step 6): a preview runs on its own `*.vercel.app` URL, which neither the OAuth clients nor the CSP know. If previews are wanted later, add `owner:<team-slug>:project:otie-portal:environment:preview` to the `sub` list, and know that they then reach the staging data. Save it as `trust.json`, replacing the account id:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::111122223333:oidc-provider/oidc.vercel.com/<team-slug>"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "oidc.vercel.com/<team-slug>:aud": "https://vercel.com/<team-slug>",
          "oidc.vercel.com/<team-slug>:sub": "owner:<team-slug>:project:otie-portal:environment:production"
        }
      }
    }
  ]
}
```

The permissions: only the portal's two keys, with the ARNs from Parameter Store (kms.md). Save as `kms.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PortalEnvelopeKeys",
      "Effect": "Allow",
      "Action": ["kms:GenerateDataKey", "kms:Decrypt"],
      "Resource": [
        "arn:aws:kms:ap-southeast-1:111122223333:key/<box-secret key id>",
        "arn:aws:kms:ap-southeast-1:111122223333:key/<school-feed key id>"
      ]
    }
  ]
}
```

```bash
aws-otie ssm get-parameters --region ap-southeast-1 \
  --names /rift/nonprod/BOX_SECRET_KMS_KEY_ID /rift/nonprod/SCHOOL_FEED_KMS_KEY_ID \
  --query 'Parameters[].Value' --output text          # the two ARNs for kms.json
aws-otie iam create-role --role-name otie-portal-vercel --max-session-duration 3600 \
  --description "Otie portal on Vercel (otie-portal, production): KMS for box secrets and school links (ADR-0031)" \
  --assume-role-policy-document file://trust.json --query Role.Arn --output text
aws-otie iam put-role-policy --role-name otie-portal-vercel --policy-name portal-kms \
  --policy-document file://kms.json
```

The `create-role` output is the role ARN for step 6. The keys' own policies need no change: they are the account's default key policies, which let IAM policies grant use.

## 5. The Vercel project

From the repository root (the Vercel CLI asks for confirmation; the commands are once only):

```bash
vercel-otie link --yes --scope <team-slug> --project otie-portal
```

If the project does not exist, `link` offers to create it. Then, in Project → Settings:

- **Build and Deployment:** Root Directory `apps/web`, "Include files outside the root directory" on (the default). Framework, install, build and ignore commands come from `apps/web/vercel.json`: pnpm with a filtered install, `turbo run build --filter "@rift/web..."` (the workspace packages build to `dist/` first), and `turbo query affected` to skip deployments that don't touch the portal or its packages. Node.js version **24.x**.
- **Functions:** region `sin1` (also in `vercel.json`); Fluid compute on (the default). The default maximum duration (300 s on Pro) covers the toolhost call's 60 s timeout.
- **Security:** OIDC federation issuer mode **Team** (step 4).
- **Git:** production branch `launch` until launch, then `main`.

Domains (Project → Settings → Domains, or):

```bash
vercel-otie domains add app.heyotie.com otie-portal
vercel-otie domains add share.heyotie.com otie-portal
```

At Namecheap, set the records Vercel shows for each (a `CNAME` for each subdomain), and remove the old A records for `app` and `share` that pointed at the server. `vault.heyotie.com` and `tools.heyotie.com` keep their A records to the server's IP.

## 6. Environment variables

The table is in [README.md, "The portal on Vercel"](README.md#the-portal-on-vercel). `vercel-env.sh` writes all of it to the Production environment from Parameter Store, the CA file and the role ARN, with values only on stdin:

```bash
VERCEL=vercel-otie AWS=aws-otie deploy/staging/vercel-env.sh ~/.otie/db-tls/ca.crt \
  arn:aws:iam::111122223333:role/otie-portal-vercel --dry-run    # the names it will set
VERCEL=vercel-otie AWS=aws-otie deploy/staging/vercel-env.sh ~/.otie/db-tls/ca.crt \
  arn:aws:iam::111122223333:role/otie-portal-vercel
vercel-otie deploy --prod                                         # or push to the production branch
```

A deploy from your machine uploads the repository root minus `.vercelignore` (the CLI doesn't read `.gitignore`): no local secrets, `node_modules`, `.turbo` or build output, about 14 MB.

`PUBLIC_URL`, `PAGE_BASE_URL` and `VAULT_PUBLIC_URL` are read at build time too (redirects and CSP), so change them only with a new deployment. After rotating `RIFT_APP_DB_PASSWORD` or any shared key in Parameter Store: deploy the server, rerun `vercel-env.sh`, then redeploy the portal. Between the two, the portal fails to log in.

## 7. Check

- `https://app.heyotie.com/signin` loads; Google and Microsoft sign-in return to `https://app.heyotie.com/api/oauth/*/callback` (the redirect URIs in README.md stay the same).
- `https://share.heyotie.com/` redirects to `https://app.heyotie.com/`; a real shared page opens on `share`.
- Signing up reaches the plan step (the box on Boat: Postgres through PgBouncer and KMS through the role both work).
- Approvals: answering one works (the tools host's `/portal`).
- CloudTrail shows `AssumeRoleWithWebIdentity` by `oidc.vercel.com/<team-slug>` and `GenerateDataKey`/`Decrypt` by `otie-portal-vercel`.
- On the server: `docker logs otie-pgbouncer` shows the portal's logins (`login attempt: db=rift user=rift_app tls=TLSv1.3/…`).
