# Staging KMS keys and the instance role

> For `rift-test-vm` (ap-southeast-1). Run these as a person with KMS and IAM admin rights in the staging account, once. Account id `111122223333`, the role name and the instance id below are placeholders.

The stack encrypts four kinds of data with envelope keys from KMS (`@rift/crypto`, ADR-0007): `GenerateDataKey` to seal, `Decrypt` to open. Staging uses KMS, never the `*_DEV_KEY` variables. `deploy.sh` refuses an env file that has a dev key or lacks one of these four.

| Env variable             | Alias                            | What it seals                                                | Used by              |
| ------------------------ | -------------------------------- | ------------------------------------------------------------ | -------------------- |
| `WA_AUTH_KMS_KEY_ID`     | `alias/otie-staging-wa-auth`     | Baileys creds and Signal keys (`app.wa_auth`, `own_wa_auth`) | gateway              |
| `BOX_SECRET_KMS_KEY_ID`  | `alias/otie-staging-box-secret`  | Box agent tokens and route secrets (`app.boxes`)             | web, worker, gateway |
| `VAULT_KMS_KEY_ID`       | `alias/otie-staging-vault`       | Saved Vault logins                                           | vault                |
| `SCHOOL_FEED_KMS_KEY_ID` | `alias/otie-staging-school-feed` | School calendar links                                        | web, toolhost        |

"web" is the portal on Vercel (ADR-0031). It uses these two keys through its own IAM role, `otie-portal-vercel`, which it assumes with its Vercel OIDC token and which may use only these two keys: [vercel.md](vercel.md), step 4. The instance role below serves the containers on the server.

## 1. Create the keys

Symmetric keys with yearly automatic rotation. The CLI prints only metadata.

```bash
export AWS_REGION=ap-southeast-1
for name in wa-auth box-secret vault school-feed; do
  id=$(aws kms create-key --description "Otie staging: $name envelopes" \
    --key-usage ENCRYPT_DECRYPT --key-spec SYMMETRIC_DEFAULT \
    --tags TagKey=app,TagValue=otie TagKey=env,TagValue=staging \
    --query KeyMetadata.KeyId --output text)
  aws kms enable-key-rotation --key-id "$id"
  aws kms create-alias --alias-name "alias/otie-staging-$name" --target-key-id "$id"
  echo "$name $(aws kms describe-key --key-id "$id" --query KeyMetadata.Arn --output text)"
done
```

Put each ARN in Parameter Store (a String; an ARN is not a secret):

```bash
aws ssm put-parameter --type String --name /rift/nonprod/WA_AUTH_KMS_KEY_ID     --value arn:aws:kms:…
aws ssm put-parameter --type String --name /rift/nonprod/BOX_SECRET_KMS_KEY_ID  --value arn:aws:kms:…
aws ssm put-parameter --type String --name /rift/nonprod/VAULT_KMS_KEY_ID       --value arn:aws:kms:…
aws ssm put-parameter --type String --name /rift/nonprod/SCHOOL_FEED_KMS_KEY_ID --value arn:aws:kms:…
```

Never schedule deletion of these keys while staging data exists: whatever they sealed is gone with them.

## 2. The instance role's policy

Attach this as an inline policy to the role of `rift-test-vm`'s instance profile (for example `otie-staging-instance`). Also attach the AWS managed `AmazonSSMManagedInstanceCore` policy, which Session Manager needs. Replace the account id and the four key ids.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "EnvelopeKeys",
      "Effect": "Allow",
      "Action": ["kms:GenerateDataKey", "kms:Decrypt", "kms:DescribeKey"],
      "Resource": [
        "arn:aws:kms:ap-southeast-1:111122223333:key/<wa-auth key id>",
        "arn:aws:kms:ap-southeast-1:111122223333:key/<box-secret key id>",
        "arn:aws:kms:ap-southeast-1:111122223333:key/<vault key id>",
        "arn:aws:kms:ap-southeast-1:111122223333:key/<school-feed key id>"
      ]
    },
    {
      "Sid": "ReadStagingParameters",
      "Effect": "Allow",
      "Action": ["ssm:GetParametersByPath"],
      "Resource": [
        "arn:aws:ssm:ap-southeast-1:111122223333:parameter/rift/nonprod",
        "arn:aws:ssm:ap-southeast-1:111122223333:parameter/rift/nonprod/*"
      ]
    },
    {
      "Sid": "ProbeAndMigrateMetrics",
      "Effect": "Allow",
      "Action": "cloudwatch:PutMetricData",
      "Resource": "*",
      "Condition": { "StringEquals": { "cloudwatch:namespace": "Otie/staging" } }
    },
    {
      "Sid": "ContainerLogs",
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"],
      "Resource": [
        "arn:aws:logs:ap-southeast-1:111122223333:log-group:/otie/staging/*",
        "arn:aws:logs:ap-southeast-1:111122223333:log-group:/otie/staging/*:log-stream:*"
      ]
    }
  ]
}
```

Notes:

- **SecureStrings.** With the default `aws/ssm` key, `--with-decryption` needs no KMS statement: that AWS managed key lets any principal in the account decrypt through SSM. If you put the parameters under a customer managed key (`OTIE_SSM_KMS_KEY` in `gen-keys.sh`), add `kms:Decrypt` on that key with the condition `"kms:ViaService": "ssm.ap-southeast-1.amazonaws.com"`.
- **No write access.** The role has no `ssm:PutParameter`, `kms:CreateKey` or `logs:CreateLogGroup`. The log groups come from `infra/alarms.yaml` (`/otie/staging/{gateway,worker,toolhost,web,vault}`), and `gen-keys.sh` runs as a person.
- **The vault key is not limited to the vault container.** ADR-0012 says only the vault container may decrypt with the vault key. On this server every container that reaches the instance metadata service gets the same role, so any of them could use all four keys. That is a known staging gap (README.md, "Security trade-offs"). Separate roles per container need ECS task roles, or per-service credentials, which is the ECS layout.

## 3. Let containers reach the role

Containers sit one network hop behind the host, so IMDSv2 must allow a hop limit of 2. Otherwise KMS calls inside the containers fail with "Could not load credentials".

```bash
aws ec2 modify-instance-metadata-options --instance-id i-0123456789abcdef0 \
  --http-tokens required --http-put-response-hop-limit 2 --http-endpoint enabled
```

Check from the server: `docker run --rm amazon/aws-cli sts get-caller-identity` should name the instance role.
