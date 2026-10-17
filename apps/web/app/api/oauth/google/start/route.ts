import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { CALLBACK_PATH, fakeAuthorizeUrl, googleAuthorizeUrl, newOAuthState } from "@/lib/google";
import { cookieName, OAUTH_COOKIE, returnPage } from "@/lib/names";
import { seal } from "@/lib/seal";

/**
 * "Continue with Google" (sign-in only): a fresh state, nonce and PKCE verifier go into a signed,
 * httpOnly cookie scoped to the OAuth routes for 10 minutes; then off to Google (or the fake
 * Google screen in development).
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  if (!c.fakeGoogle && !c.google) {
    return new NextResponse("Google sign-in is not configured", { status: 503 });
  }
  const oauth = newOAuthState(returnPage(request.nextUrl.searchParams.get("next")));
  jar.set(cookieName(OAUTH_COOKIE, c.secureCookies, true), seal(oauth, c.cookieKey, 600), {
    httpOnly: true,
    secure: c.secureCookies,
    sameSite: "lax",
    path: "/api/oauth",
    maxAge: 600,
  });
  const target =
    c.fakeGoogle || !c.google
      ? fakeAuthorizeUrl(c.publicUrl, oauth)
      : googleAuthorizeUrl({
          clientId: c.google.clientId,
          redirectUri: `${c.publicUrl}${CALLBACK_PATH}`,
          oauth,
        });
  return NextResponse.redirect(target, { headers: { "cache-control": "no-store" } });
}
