import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { clearSignupCookies, getSignupName, setSessionCookie } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  CALLBACK_PATH,
  decodeFakeCode,
  exchangeGoogleCode,
  type GoogleProfile,
  type OAuthState,
} from "@/lib/google";
import { OAUTH_COOKIE } from "@/lib/names";
import { createSession, getProgress, pathFor, signIn } from "@/lib/onboarding";
import { unseal } from "@/lib/seal";

/**
 * Google's redirect back after sign-in (ADR-0011: verify, persist, move on). Only the Google
 * account's id, email and name are used; no Google token is kept.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  const to = (path: string) =>
    NextResponse.redirect(new URL(path, c.publicUrl), { headers: { "cache-control": "no-store" } });
  const oauth = unseal<OAuthState>(jar.get(OAUTH_COOKIE)?.value, c.cookieKey);
  jar.delete({ name: OAUTH_COOKIE, path: "/api/oauth" });
  const name = await getSignupName();
  const fail = (reason: "cancelled" | "failed") =>
    to(`${name ? "/start" : "/signin"}?error=${reason}`);

  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (!oauth || !state || state !== oauth.state) return fail("failed");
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

  const result = await signIn(
    db(),
    { provider: "google", subject: google.subject, email: google.email },
    name ?? google.name?.split(" ")[0] ?? null,
  );
  await setSessionCookie(await createSession(db(), result.userId));
  await clearSignupCookies();
  const progress = await getProgress(db(), result.userId);
  return to(progress ? pathFor(progress) : "/");
}
