import { type NextRequest, NextResponse } from "next/server";
import { returnPageFor, SECURE_SESSION_COOKIE, SESSION_COOKIE } from "./lib/names";

/**
 * Optimistic check only (ADR-0011): no session cookie on a signed-in page → sign-in. The real
 * check (session in the database, user, role and step) happens in the DAL on every request.
 * `/start` itself and `/join/:token` stay public: they are the ways in.
 */
export function proxy(request: NextRequest): NextResponse {
  const hasSession =
    request.cookies.has(SESSION_COOKIE) || request.cookies.has(SECURE_SESSION_COOKIE);
  if (!hasSession) {
    // Live pages come back to themselves after sign-in (an allowlisted name, never a URL).
    const page = returnPageFor(request.nextUrl.pathname);
    const next = page ? `?next=${page}` : "";
    return NextResponse.redirect(new URL(`/signin${next}`, request.url));
  }
  return NextResponse.next();
}

export const config = {
  // Exactly /p/week, /p/school/<child> and /p/trip/<id>: token pages (/p/<token>) work without a
  // session.
  matcher: [
    "/start/:path+",
    "/family",
    "/account",
    "/p/week",
    "/p/school/:child",
    "/p/trip/:id",
    "/home",
    "/profile",
    "/approvals",
    "/connections/:path*",
    "/automations",
    "/settings/:path*",
    "/vault",
    "/vault/:path+",
  ],
};
