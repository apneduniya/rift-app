import { KMSClient } from "@aws-sdk/client-kms";
import { DevKeyProvider, type KeyProvider, KmsKeyProvider } from "@rift/crypto";
import { createDatabase } from "@rift/db";
import { createVaultService } from "./server.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/**
 * The vault's own key: KMS (`VAULT_KMS_KEY_ID`, a key only this service may use) in staging and
 * production; a local 32-byte hex key (`VAULT_DEV_KEY`) in development, refused in production.
 * No cache: every unwrap is a KMS call, so CloudTrail records each use.
 */
function vaultKeys(): KeyProvider {
  const kms = process.env["VAULT_KMS_KEY_ID"];
  if (kms) return new KmsKeyProvider(new KMSClient({}), kms);
  if (process.env["NODE_ENV"] === "production") throw new Error("VAULT_KMS_KEY_ID is required");
  const dev = required("VAULT_DEV_KEY");
  if (!/^[0-9a-f]{64}$/i.test(dev)) throw new Error("VAULT_DEV_KEY must be 64 hex characters");
  return new DevKeyProvider(new Uint8Array(Buffer.from(dev, "hex")));
}

const { db } = createDatabase(required("DATABASE_URL"));
const port = Number(process.env["PORT"] ?? 4650);
createVaultService({
  db,
  keys: vaultKeys(),
  formKey: required("VAULT_FORM_KEY"),
  taskKey: required("VAULT_TASK_KEY"),
  portalUrl: required("PUBLIC_URL"),
}).listen(port, process.env["VAULT_HOST"] ?? "127.0.0.1", () => {
  process.stdout.write(`vault listening on :${port}\n`);
});
