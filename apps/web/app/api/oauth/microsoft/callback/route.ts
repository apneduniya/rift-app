import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { requestIp } from "@/lib/dal";
import { db } from "@/lib/db";
import type { OAuthState } from "@/lib/google";
import {
  decodeFakeMicrosoftCode,
  exchangeMicrosoftCode,
  MICROSOFT_CALLBACK_PATH,
  type MicrosoftProfile,
} from "@/lib/microsoft";
import { cookieName, expiredCookie, OAUTH_COOKIE, returnPage } from "@/lib/names";
import { allowAttempt } from "@/lib/onboarding";
import { safeEqual, unseal } from "@/lib/seal";
import { finishSignIn } from "@/lib/signin";

/**
 * Microsoft's redirect back after sign-in (`response_mode=query`). Same rules as Google's: state
 * from the signed cookie in constant time, rate limit, code exchange with PKCE, ID token claims
 * checked (tenant issuer, audience, expiry, nonce). An address Microsoft does not mark as domain
 * verified (`xms_edov`) can sign in and sign up but never links to or claims an account.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  const to = (path: string) =>
    NextResponse.redirect(new URL(path, c.publicUrl), { headers: { "cache-control": "no-store" } });
  const oauthCookie = cookieName(OAUTH_COOKIE, c.secureCookies, true);
  const oauth = unseal<OAuthState>(jar.get(oauthCookie)?.value, c.cookieKey);
  jar.set(expiredCookie(oauthCookie, c.secureCookies, "/api/oauth"));
  const fail = (reason: "cancelled" | "failed") => to(`/signin?error=${reason}&via=microsoft`);

  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (!oauth || !state || !safeEqual(state, oauth.state)) return fail("failed");
  if (!(await allowAttempt(db(), c.codeHashKey, "oauthIp", await requestIp())))
    return fail("failed");
  if (params.get("error"))
    return fail(params.get("error") === "access_denied" ? "cancelled" : "failed");
  const authCode = params.get("code");
  if (!authCode) return fail("failed");

  let profile: MicrosoftProfile | null;
  try {
    if (c.fakeMicrosoft) profile = decodeFakeMicrosoftCode(authCode);
    else if (c.microsoft)
      profile = await exchangeMicrosoftCode({
        code: authCode,
        verifier: oauth.verifier,
        nonce: oauth.nonce,
        clientId: c.microsoft.clientId,
        clientSecret: c.microsoft.clientSecret,
        redirectUri: `${c.publicUrl}${MICROSOFT_CALLBACK_PATH}`,
      });
    else profile = null;
  } catch {
    profile = null;
  }
  if (!profile) return fail("failed");

  const next = await finishSignIn(
    {
      provider: "microsoft",
      subject: profile.subject,
      email: profile.email,
      emailVerified: profile.emailVerified,
    },
    profile.name?.split(" ")[0] ?? null,
    returnPage(oauth.next),
  );
  return next ? to(next) : fail("failed");
}
