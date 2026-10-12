import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { clearSessionCookie } from "@/lib/dal";
import { db } from "@/lib/db";
import { sessionCookieName } from "@/lib/names";
import { revokeSession } from "@/lib/onboarding";

/** Sign out: the session is revoked server-side, then the cookie is cleared (ADR-0011). */
export async function POST(): Promise<NextResponse> {
  const c = config();
  const token = (await cookies()).get(sessionCookieName(c.secureCookies))?.value;
  if (token) await revokeSession(db(), token);
  await clearSessionCookie();
  return NextResponse.redirect(new URL("/", c.publicUrl), { status: 303 });
}
