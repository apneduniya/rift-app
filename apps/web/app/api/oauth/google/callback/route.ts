import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { getSignupName, requestIp, setPendingGoogle, startSession } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  CALLBACK_PATH,
  decodeFakeCode,
  exchangeGoogleCode,
  type GoogleProfile,
  type OAuthState,
} from "@/lib/google";
import { cookieName, expiredCookie, OAUTH_COOKIE } from "@/lib/names";
import { allowAttempt, getProgress, knownGoogleAccount, pathFor, signIn } from "@/lib/onboarding";
import { safeEqual, unseal } from "@/lib/seal";

/**
 * Google's redirect back after sign-in (ADR-0011: verify, persist, move on). Only the Google
 * account's id, email and name are used; no Google token is kept. The redirect URI is fixed
 * from `PUBLIC_URL` (never taken from the request) and must match the one registered at Google.
 *
 * One account per person: a Google account Google vouches for (verified Gmail or Workspace
 * address) signs in to — or joins — the account with that verified address. A new Google
 * account whose address Google doesn't vouch for must first confirm it with an email code.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  const to = (path: string) =>
    NextResponse.redirect(new URL(path, c.publicUrl), { headers: { "cache-control": "no-store" } });
  const oauthCookie = cookieName(OAUTH_COOKIE, c.secureCookies, true);
  const oauth = unseal<OAuthState>(jar.get(oauthCookie)?.value, c.cookieKey);
  jar.set(expiredCookie(oauthCookie, c.secureCookies, "/api/oauth"));
  const name = await getSignupName();
  const fail = (reason: "cancelled" | "failed") =>
    to(`${name ? "/start" : "/signin"}?error=${reason}`);

  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (!oauth || !state || !safeEqual(state, oauth.state)) return fail("failed");
  if (!(await allowAttempt(db(), c.codeHashKey, "googleIp", await requestIp())))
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

  const firstName = name ?? google.name?.split(" ")[0] ?? null;
  if (!google.emailVerified && !(await knownGoogleAccount(db(), google.subject))) {
    await setPendingGoogle({ subject: google.subject, email: google.email, name: firstName });
    return to("/start/email?confirm=google");
  }
  const result = await signIn(
    db(),
    {
      provider: "google",
      subject: google.subject,
      email: google.email,
      emailVerified: google.emailVerified,
    },
    firstName,
  );
  if (!result) return fail("failed");
  await startSession(result.userId);
  const progress = await getProgress(db(), result.userId);
  return to(progress ? pathFor(progress) : "/");
}
