import { type NextRequest, NextResponse } from "next/server";
import { SECURE_SESSION_COOKIE, SESSION_COOKIE } from "./lib/names";

/**
 * Optimistic check only (ADR-0011): no session cookie on a signed-in page → sign-in. The real
 * check (session in the database, user, step) happens in the DAL on every request.
 */
export function proxy(request: NextRequest): NextResponse {
  const hasSession =
    request.cookies.has(SESSION_COOKIE) || request.cookies.has(SECURE_SESSION_COOKIE);
  if (!hasSession) return NextResponse.redirect(new URL("/signin", request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/onboarding/:path*", "/account"],
};
