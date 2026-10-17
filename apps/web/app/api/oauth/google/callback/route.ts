import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { requestIp } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  CALLBACK_PATH,
  decodeFakeCode,
  exchangeGoogleCode,
  type GoogleProfile,
  type OAuthState,
} from "@/lib/google";
import { cookieName, expiredCookie, OAUTH_COOKIE, returnPage } from "@/lib/names";
import { allowAttempt } from "@/lib/onboarding";
import { safeEqual, unseal } from "@/lib/seal";
import { finishSignIn } from "@/lib/signin";

/**
 * Google's redirect back after sign-in (ADR-0011: verify, persist, move on). Only the Google
 * account's id, email and name are used; no Google token is kept. The redirect URI is fixed from
 * `PUBLIC_URL` (never taken from the request) and must match the one registered at Google.
 *
 * One account per person: an address Google vouches for (verified Gmail or Workspace) signs in to
 * — or joins — the account with that verified address. Any other address can sign in and sign up,
 * but never links to or claims an existing account.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  const to = (path: string) =>
    NextResponse.redirect(new URL(path, c.publicUrl), { headers: { "cache-control": "no-store" } });
  const oauthCookie = cookieName(OAUTH_COOKIE, c.secureCookies, true);
  const oauth = unseal<OAuthState>(jar.get(oauthCookie)?.value, c.cookieKey);
  jar.set(expiredCookie(oauthCookie, c.secureCookies, "/api/oauth"));
  const fail = (reason: "cancelled" | "failed") => to(`/signin?error=${reason}&via=google`);

  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (!oauth || !state || !safeEqual(state, oauth.state)) return fail("failed");
  if (!(await allowAttempt(db(), c.codeHashKey, "oauthIp", await requestIp())))
    return fail("failed");
  if (params.get("error"))
    return fail(params.get("error") === "access_denied" ? "cancelled" : "failed");
  const authCode = params.get("code");
  if (!authCode) return fail("failed");

  let google: GoogleProfile | null;
  try {
    if (c.fakeGoogle) google = decodeFakeCode(authCode);
    else if (c.google)
      google = await exchangeGoogleCode({
        code: authCode,
        verifier: oauth.verifier,
        nonce: oauth.nonce,
        clientId: c.google.clientId,
        clientSecret: c.google.clientSecret,
        redirectUri: `${c.publicUrl}${CALLBACK_PATH}`,
      });
    else google = null;
  } catch {
    google = null;
  }
  if (!google) return fail("failed");

  const next = await finishSignIn(
    {
      provider: "google",
      subject: google.subject,
      email: google.email,
      emailVerified: google.emailVerified,
    },
    google.name?.split(" ")[0] ?? null,
    returnPage(oauth.next),
  );
  return next ? to(next) : fail("failed");
}
