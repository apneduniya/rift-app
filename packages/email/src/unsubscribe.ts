import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * "Stop reminders" links (RFC 8058 one-click). The token names the user and is signed with
 * `EMAIL_LINK_KEY` (shared by the worker that sends and the portal that receives). It does not
 * expire — an unsubscribe link must keep working — and it can do exactly one thing: turn setup
 * reminders off for that user. It never signs anyone in.
 */
const PURPOSE = "rift.unsubscribe.setup_reminders.v1";

export function unsubscribeToken(userId: string, key: string): string {
  if (key.length < 32) throw new RangeError("unsubscribeToken: key must be at least 32 characters");
  return `${Buffer.from(userId).toString("base64url")}.${mac(userId, key)}`;
}

/** The user id in a valid token, or null. */
export function readUnsubscribeToken(token: string | null | undefined, key: string): string | null {
  if (!token || token.length > 200) return null;
  const [id, sig] = token.split(".");
  if (!id || !sig) return null;
  const userId = Buffer.from(id, "base64url").toString("utf8");
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const expected = Buffer.from(mac(userId, key));
  const got = Buffer.from(sig);
  return got.length === expected.length && timingSafeEqual(got, expected) ? userId : null;
}

export function unsubscribeUrl(publicUrl: string, userId: string, key: string): string {
  return `${publicUrl.replace(/\/$/, "")}/api/email/unsubscribe?t=${unsubscribeToken(userId, key)}`;
}

function mac(userId: string, key: string): string {
  return createHmac("sha256", key).update(`${PURPOSE}:${userId}`).digest("base64url");
}
