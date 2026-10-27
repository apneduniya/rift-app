import { KMSClient, type KMSClientConfig } from "@aws-sdk/client-kms";

/**
 * How a service reaches KMS. On the EC2 server nothing is passed: the SDK's default chain finds
 * the instance role. On Vercel the portal passes a web-identity provider (Vercel OIDC → an IAM
 * role, ADR-0031), so no static AWS key exists anywhere.
 */
export interface KmsOptions {
  credentials?: KMSClientConfig["credentials"];
}

const ARN_REGION = /^arn:aws[a-z-]*:kms:([a-z0-9-]+):/;

/**
 * The KMS client for one key. The region comes from the key's ARN when it is one, so a platform
 * that sets AWS_REGION to where the code runs (Vercel) still reaches the key's region; a bare key
 * id or alias falls back to the SDK's default region (AWS_REGION).
 */
export function kmsClient(keyId: string, options: KmsOptions = {}): KMSClient {
  const region = ARN_REGION.exec(keyId)?.[1];
  return new KMSClient({
    ...(region ? { region } : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
  });
}
