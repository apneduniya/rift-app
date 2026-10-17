import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { newOAuthState } from "@/lib/google";
import { fakeMicrosoftUrl, MICROSOFT_CALLBACK_PATH, microsoftAuthorizeUrl } from "@/lib/microsoft";
import { cookieName, OAUTH_COOKIE, returnPage } from "@/lib/names";
import { seal } from "@/lib/seal";

/**
 * "Continue with Microsoft" (sign-in only): a fresh state, nonce and PKCE verifier go into a
 * signed, httpOnly cookie scoped to the OAuth routes for 10 minutes; then off to Microsoft (or the
 * fake sign-in screen in development).
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  if (!c.fakeMicrosoft && !c.microsoft) {
    return new NextResponse("Microsoft sign-in is not configured", { status: 503 });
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
    c.fakeMicrosoft || !c.microsoft
      ? fakeMicrosoftUrl(c.publicUrl, oauth)
      : microsoftAuthorizeUrl({
          clientId: c.microsoft.clientId,
          redirectUri: `${c.publicUrl}${MICROSOFT_CALLBACK_PATH}`,
          oauth,
        });
  return NextResponse.redirect(target, { headers: { "cache-control": "no-store" } });
}
