import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Small signed values for short-lived cookies (the S1 plan choice, OAuth state + PKCE verifier).
 * HMAC-SHA256 over the payload; `exp` is checked on open. Integrity only: put nothing secret in
 * a sealed value that the user should not see (they are also httpOnly).
 */
export function seal(value: object, key: string, ttlSeconds: number, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ ...value, exp: Math.floor(now / 1000) + ttlSeconds }),
  ).toString("base64url");
  return `${payload}.${sign(payload, key)}`;
}

export function unseal<T>(sealed: string | undefined, key: string, now = Date.now()): T | null {
  if (!sealed) return null;
  const [payload, mac] = sealed.split(".");
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload, key));
  const got = Buffer.from(mac);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    if (typeof value.exp !== "number" || value.exp * 1000 < now) return null;
    return value as T;
  } catch {
    return null;
  }
}

function sign(payload: string, key: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

/** A random URL-safe token (256 bits by default). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Session tokens are stored only as their SHA-256 (they carry 256 bits, so no key is needed). */
export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** PKCE S256 challenge for a verifier (RFC 7636). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Constant-time string comparison (OAuth state and nonce). */
export function safeEqual(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y) && a === b;
}
