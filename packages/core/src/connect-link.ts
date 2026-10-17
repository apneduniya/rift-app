import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * One-tap "connect your calendar" links sent in chat (ADR-0019). The link stands in for a portal
 * session, so it is signed, bound to one user, app and private conversation, and short-lived.
 * Format: base64url(JSON claims) "." base64url(HMAC-SHA256).
 */
export interface ConnectLinkClaims {
  userId: string;
  /** Catalog app id, e.g. "google-calendar". */
  app: string;
  /** The private conversation to confirm in once connected. */
  conversationId: string;
  /** Expiry, Unix ms. */
  exp: number;
  /** Connect another account of this app, even if one is already connected. */
  another?: true;
}

export const CONNECT_LINK_TTL_MS = 30 * 60_000;

const b64 = (b: Buffer) => b.toString("base64url");
const mac = (body: string, key: string) => createHmac("sha256", key).update(body).digest();

export function signConnectLink(claims: ConnectLinkClaims, key: string): string {
  if (key.length < 32) throw new Error("connect link key must be at least 32 characters");
  const body = b64(Buffer.from(JSON.stringify(claims)));
  return `${body}.${b64(mac(body, key))}`;
}

/** The claims if the token is genuine and not expired (with `graceMs` after expiry), else null. */
export function verifyConnectLink(
  token: string,
  key: string,
  now: number,
  graceMs = 0,
): ConnectLinkClaims | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = mac(body, key);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let claims: Partial<ConnectLinkClaims>;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ConnectLinkClaims;
  } catch {
    return null;
  }
  const { userId, app, conversationId, exp, another } = claims;
  if (typeof userId !== "string" || typeof app !== "string") return null;
  if (typeof conversationId !== "string" || typeof exp !== "number") return null;
  if (now > exp + graceMs) return null;
  return { userId, app, conversationId, exp, ...(another === true ? { another } : {}) };
}

/**
 * The link to send: `<base>/c/<token>`. `app` is a catalog app id, or "plan" to reconnect the
 * person's AI plan (Claude or ChatGPT).
 */
export function connectLinkUrl(
  baseUrl: string,
  key: string,
  claims: Omit<ConnectLinkClaims, "exp">,
  now: number,
): string {
  return `${baseUrl.replace(/\/$/, "")}/c/${signConnectLink({ ...claims, exp: now + CONNECT_LINK_TTL_MS }, key)}`;
}
