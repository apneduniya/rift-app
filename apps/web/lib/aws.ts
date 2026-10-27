import "server-only";
import type { KmsOptions } from "@rift/crypto";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";

/**
 * KMS credentials for the portal (ADR-0031). On Vercel, `AWS_ROLE_ARN` names the IAM role the
 * deployment assumes with its Vercel OIDC token (deploy/staging/vercel.md): short-lived
 * credentials, no static AWS key anywhere. Without it (the EC2 server, local development) the
 * SDK's default chain is used, as before.
 */
export function kmsOptions(env: Record<string, string | undefined> = process.env): KmsOptions {
  const roleArn = env["AWS_ROLE_ARN"];
  return roleArn ? { credentials: awsCredentialsProvider({ roleArn }) } : {};
}
