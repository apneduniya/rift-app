import { createHmac } from "node:crypto";

/**
 * Codes (invites, WhatsApp link codes) are stored only as a keyed hash, so a database dump
 * cannot be used to redeem them. The key lives in the secret store, never in the database.
 */
export function hashCode(normalizedCode: string, key: string): string {
  if (key.length < 32) throw new RangeError("hashCode: key must be at least 32 characters");
  return createHmac("sha256", key).update(normalizedCode).digest("hex");
}
