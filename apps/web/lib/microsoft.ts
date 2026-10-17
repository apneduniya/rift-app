import { decodeFakeCode, type Fetch, type OAuthState } from "./google";
import { pkceChallenge, safeEqual } from "./seal";

/**
 * "Continue with Microsoft" — sign-in only, through the Microsoft identity platform v2.0 with
 * OpenID Connect: authorization code + PKCE (S256), `state` bound to a signed cookie and `nonce`,
 * on the `common` endpoint (work, school and personal Microsoft accounts). Scopes `openid email
 * profile` only; no Graph or mail scopes (mail and calendars connect through Composio, ADR-0019).
 * `response_mode=query`: a `form_post` callback would be blocked by our CSP `form-action 'self'`
 * and would arrive without SameSite=Lax cookies.
 */
export const SIGN_IN_SCOPES = ["openid", "email", "profile"] as const;

export const MICROSOFT_CALLBACK_PATH = "/api/oauth/microsoft/callback";

const AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";

/** The tenant of personal Microsoft accounts (outlook.com, hotmail.com, live.com). */
export const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

export function microsoftAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  oauth: OAuthState;
}): string {
  const p = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: SIGN_IN_SCOPES.join(" "),
    state: input.oauth.state,
    nonce: input.oauth.nonce,
    code_challenge: pkceChallenge(input.oauth.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${AUTHORITY}/authorize?${p.toString()}`;
}

/** The fake Microsoft screen (development only): the shared fake sign-in page. */
export function fakeMicrosoftUrl(publicUrl: string, oauth: OAuthState): string {
  return `${publicUrl}/dev/google?${new URLSearchParams({ state: oauth.state, provider: "microsoft" }).toString()}`;
}

/**
 * Who signed in. The subject is `<tid>:<oid>` (the tenant and the user's object id, Microsoft's
 * stable identifier for a person; `sub` as a fallback). Nothing else from Microsoft is kept.
 */
export interface MicrosoftProfile {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

/**
 * Microsoft's `email` claim "isn't guaranteed to be correct, and is mutable over time - never use
 * it for authorization" (optional claims reference). An address may link accounts only when
 * Microsoft says the email's domain owner is verified: the `xms_edov` optional claim (configure
 * `email` and `xms_edov` as ID token optional claims in the app registration). Without it the
 * address is unverified: the person can sign in and sign up, but the address never joins or
 * claims an Otie account.
 */
export function microsoftVerified(claims: { email?: unknown; xms_edov?: unknown }): boolean {
  if (typeof claims.email !== "string" || claims.email.length === 0) return false;
  return claims.xms_edov === true || claims.xms_edov === "true" || claims.xms_edov === "1";
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks an ID token's claims (OpenID Connect Core §3.1.3.7, Microsoft's multi-tenant guidance):
 * on `common` the issuer carries the user's tenant, so it must be exactly
 * `https://login.microsoftonline.com/{tid}/v2.0` for the token's own `tid`; audience is our client
 * id; not expired; our nonce.
 */
export function checkMicrosoftClaims(
  claims: Record<string, unknown>,
  input: { clientId: string; nonce: string; now: number },
): MicrosoftProfile {
  const tid = claims["tid"];
  if (typeof tid !== "string" || !GUID.test(tid)) throw new MicrosoftError("bad tenant");
  if (claims["iss"] !== `https://login.microsoftonline.com/${tid}/v2.0`)
    throw new MicrosoftError("bad issuer");
  if (claims["aud"] !== input.clientId) throw new MicrosoftError("bad audience");
  const exp = claims["exp"];
  if (typeof exp !== "number" || exp < Math.floor(input.now / 1000))
    throw new MicrosoftError("expired");
  const nonce = claims["nonce"];
  if (typeof nonce !== "string" || !safeEqual(nonce, input.nonce))
    throw new MicrosoftError("bad nonce");
  const oid = claims["oid"];
  const sub = claims["sub"];
  const id = typeof oid === "string" && oid ? oid : typeof sub === "string" && sub ? sub : null;
  if (!id) throw new MicrosoftError("missing subject");
  const preferred = claims["preferred_username"];
  const email =
    typeof claims["email"] === "string" && claims["email"]
      ? claims["email"]
      : typeof preferred === "string" && preferred.includes("@")
        ? preferred
        : null;
  if (!email) throw new MicrosoftError("missing email");
  return {
    subject: `${tid}:${id}`,
    email,
    emailVerified: microsoftVerified({ email: claims["email"], xms_edov: claims["xms_edov"] }),
    name:
      typeof claims["given_name"] === "string" && claims["given_name"]
        ? claims["given_name"]
        : typeof claims["name"] === "string" && claims["name"]
          ? claims["name"]
          : null,
  };
}

/**
 * Exchanges the code at Microsoft's token endpoint (with our client secret and the PKCE
 * verifier) and reads the ID token. It comes straight from Microsoft over TLS, so its claims are
 * checked without a signature check (OpenID Connect Core §3.1.3.7). No token is kept.
 */
export async function exchangeMicrosoftCode(input: {
  code: string;
  verifier: string;
  nonce: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: Fetch;
  now?: number;
}): Promise<MicrosoftProfile> {
  const f = input.fetch ?? fetch;
  const res = await f(`${AUTHORITY}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      scope: SIGN_IN_SCOPES.join(" "),
    }),
  });
  if (!res.ok) throw new MicrosoftError(`token exchange failed (${res.status})`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new MicrosoftError("no id_token");
  const part = body.id_token.split(".")[1];
  if (!part) throw new MicrosoftError("malformed id_token");
  const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  return checkMicrosoftClaims(claims, {
    clientId: input.clientId,
    nonce: input.nonce,
    now: input.now ?? Date.now(),
  });
}

/** Development: the fake sign-in page's code, as a Microsoft profile (fictional people only). */
export function decodeFakeMicrosoftCode(code: string): MicrosoftProfile | null {
  const p = decodeFakeCode(code);
  return p ? { ...p, subject: `fake-tenant:${p.subject}` } : null;
}

export class MicrosoftError extends Error {}
