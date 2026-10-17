import type { ReturnPage } from "./names";
import { pkceChallenge, randomToken, safeEqual } from "./seal";

/**
 * "Continue with Google" — sign-in only (Adarsh, 2026-10-12): authorization code + PKCE, scopes
 * `openid email profile`, state bound to a signed cookie, no refresh token and no Google data
 * scopes (apps connect through Composio, ADR-0019). In development a fake Google screen stands in
 * for Google and hands back a `fake.` code that only the fake exchange accepts.
 */
export const SIGN_IN_SCOPES = ["openid", "email", "profile"] as const;

export const CALLBACK_PATH = "/api/oauth/google/callback";

/** What travels in the signed OAuth cookie between the start and the callback. */
export interface OAuthState {
  state: string;
  verifier: string;
  nonce: string;
  /** Where to go after sign-in (an allowlisted page name, `RETURN_PAGES`). */
  next?: ReturnPage;
}

export function newOAuthState(next: ReturnPage | null = null): OAuthState {
  return {
    state: randomToken(24),
    verifier: randomToken(48),
    nonce: randomToken(16),
    ...(next ? { next } : {}),
  };
}

export function googleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  oauth: OAuthState;
}): string {
  const p = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: SIGN_IN_SCOPES.join(" "),
    state: input.oauth.state,
    nonce: input.oauth.nonce,
    code_challenge: pkceChallenge(input.oauth.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
}

/** The fake Google screen (development only), served by the portal itself. */
export function fakeAuthorizeUrl(publicUrl: string, oauth: OAuthState): string {
  return `${publicUrl}/dev/google?${new URLSearchParams({ state: oauth.state }).toString()}`;
}

/**
 * Who signed in. Nothing else from Google is kept. `emailVerified` is true only where Google is
 * authoritative for the address — `email_verified` and either a Gmail address or a Workspace
 * account (`hd`) — so it can link accounts. Other addresses may have been verified once, at
 * account creation, and changed hands since (Google's ID token guidance); they are confirmed
 * with an email code before they can link.
 */
export interface GoogleProfile {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

export function googleAuthoritative(claims: {
  email: string;
  email_verified?: unknown;
  hd?: unknown;
}): boolean {
  if (claims.email_verified !== true) return false;
  const email = claims.email.trim().toLowerCase();
  return email.endsWith("@gmail.com") || (typeof claims.hd === "string" && claims.hd.length > 0);
}

interface FakeProfile {
  sub: string;
  email: string;
  name: string;
  /** Development: pretend Google does not vouch for the address. */
  unverified?: boolean;
}

export function encodeFakeCode(profile: FakeProfile): string {
  return `fake.${Buffer.from(JSON.stringify(profile)).toString("base64url")}`;
}

export function decodeFakeCode(code: string): GoogleProfile | null {
  if (!code.startsWith("fake.")) return null;
  try {
    const p = JSON.parse(Buffer.from(code.slice(5), "base64url").toString("utf8")) as FakeProfile;
    if (typeof p.sub !== "string" || typeof p.email !== "string") return null;
    if (!p.email.endsWith("@example.com")) return null; // fictional people only
    return {
      subject: p.sub,
      email: p.email,
      // The fake Google plays a Workspace domain for example.com unless told otherwise.
      emailVerified: p.unverified !== true,
      name: typeof p.name === "string" && p.name ? p.name : null,
    };
  } catch {
    return null;
  }
}

export type Fetch = typeof fetch;

/**
 * Exchanges the code at Google's token endpoint and reads the ID token. It comes straight from
 * Google over TLS with our client secret, so its claims are checked (issuer, audience, expiry,
 * nonce, verified email) without a signature check (OpenID Connect Core §3.1.3.7). The access
 * token is not used or kept.
 */
export async function exchangeGoogleCode(input: {
  code: string;
  verifier: string;
  nonce: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: Fetch;
  now?: number;
}): Promise<GoogleProfile> {
  const f = input.fetch ?? fetch;
  const res = await f("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
    }),
  });
  if (!res.ok) throw new GoogleError(`token exchange failed (${res.status})`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new GoogleError("no id_token");
  const claims = parseIdToken(body.id_token);
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com")
    throw new GoogleError("bad issuer");
  if (claims.aud !== input.clientId) throw new GoogleError("bad audience");
  if (claims.azp !== undefined && claims.azp !== input.clientId) throw new GoogleError("bad azp");
  if (typeof claims.exp !== "number" || claims.exp < now) throw new GoogleError("expired");
  if (typeof claims.nonce !== "string" || !safeEqual(claims.nonce, input.nonce))
    throw new GoogleError("bad nonce");
  if (typeof claims.sub !== "string" || typeof claims.email !== "string")
    throw new GoogleError("missing claims");
  return {
    subject: claims.sub,
    email: claims.email,
    emailVerified: googleAuthoritative({
      email: claims.email,
      email_verified: claims.email_verified,
      hd: claims.hd,
    }),
    name: typeof claims.name === "string" ? claims.name : null,
  };
}

function parseIdToken(token: string): Record<string, unknown> {
  const part = token.split(".")[1];
  if (!part) throw new GoogleError("malformed id_token");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

export class GoogleError extends Error {}
