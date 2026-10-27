import { createHash } from "node:crypto";
import { decrypt, encrypt } from "./envelope.js";
import type { EncryptionContext, KeyProvider } from "./key-provider.js";
import { type KmsOptions, kmsClient } from "./kms.js";
import { CachingKeyProvider, DevKeyProvider, KmsKeyProvider } from "./providers.js";

/**
 * School calendar links (ADR-0024). A link is a bearer secret: anyone holding it reads the child's
 * calendar. It is stored only as an envelope bound to its row (table, id, family, child), so a
 * copied ciphertext opens nowhere else. The portal (Settings) and the toolhost (chat; the daily
 * read) hold the key; nothing else does.
 */
export interface SchoolFeedRef {
  id: string;
  householdId: string;
  childMemberId: string;
}

const context = (feed: SchoolFeedRef): EncryptionContext => ({
  table: "school_feeds",
  id: feed.id,
  household: feed.householdId,
  child: feed.childMemberId,
});

export const sealSchoolFeedUrl = (keys: KeyProvider, feed: SchoolFeedRef, url: string) =>
  encrypt(keys, url, context(feed));

export const openSchoolFeedUrl = (keys: KeyProvider, feed: SchoolFeedRef, envelope: string) =>
  decrypt(keys, envelope, context(feed));

/** Stops the same link being added twice for a child; salted with the family's id. */
export const schoolFeedUrlHash = (householdId: string, url: string): string =>
  createHash("sha256").update(`school-feed\n${householdId}\n${url}`).digest("hex");

export class SchoolFeedKeyError extends Error {}

/**
 * The key for calendar links: KMS with `SCHOOL_FEED_KMS_KEY_ID` (staging, production), or a local
 * 32-byte hex key in `SCHOOL_FEED_DEV_KEY` (refused in production). Neither set: null, and
 * calendar links are off. `kms` carries the portal's credentials on Vercel (kms.ts).
 */
export function schoolFeedKeysFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  production: boolean,
  kms: KmsOptions = {},
): KeyProvider | null {
  const kmsKeyId = env["SCHOOL_FEED_KMS_KEY_ID"];
  if (kmsKeyId)
    return new CachingKeyProvider(new KmsKeyProvider(kmsClient(kmsKeyId, kms), kmsKeyId));
  const devKey = env["SCHOOL_FEED_DEV_KEY"];
  if (!devKey) return null;
  if (production) throw new SchoolFeedKeyError("SCHOOL_FEED_KMS_KEY_ID is required in production");
  if (!/^[0-9a-f]{64}$/i.test(devKey))
    throw new SchoolFeedKeyError(
      "SCHOOL_FEED_DEV_KEY must be 64 hex characters (openssl rand -hex 32)",
    );
  return new DevKeyProvider(new Uint8Array(Buffer.from(devKey, "hex")));
}
