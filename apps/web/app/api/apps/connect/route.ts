import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { connectableApp } from "@/lib/apps";
import { config } from "@/lib/config";
import { APPS_CALLBACK_PATH, connector } from "@/lib/connector";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { APPS_COOKIE, cookieName } from "@/lib/names";
import { recordAppConnection } from "@/lib/onboarding";
import { STEP_PATH } from "@/lib/steps";

/** Where connecting a mail or calendar account returns: the accounts step. */
const ACCOUNTS_PATH = STEP_PATH.accounts;
import { seal } from "@/lib/seal";

/**
 * One-tap connect on step 3 (ADR-0019): asks Composio for a hosted sign-in link for this user
 * and app, remembers which connection we started in a signed cookie, and sends the person there.
 * The API key never leaves the server.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const app = connectableApp(request.nextUrl.searchParams.get("app"));
  const jar = await cookies();
  const c = config();
  const back = (q = "") => NextResponse.redirect(new URL(`${ACCOUNTS_PATH}${q}`, c.publicUrl));
  const userId = await currentUserId();
  if (!userId) return NextResponse.redirect(new URL("/signin", c.publicUrl));
  if (!app) return back();

  let started;
  try {
    // ?another=1: add a further account of this app, or reconnect one (Connections page).
    started = await connector().start(userId, app.toolkit, `${c.publicUrl}${APPS_CALLBACK_PATH}`, {
      another: request.nextUrl.searchParams.get("another") === "1",
    });
  } catch {
    return back(`?error=unavailable&app=${app.id}`);
  }
  if (started.kind === "connected") {
    await recordAppConnection(db(), userId, {
      toolkit: app.toolkit,
      externalAccountId: started.externalAccountId,
      status: "ok",
    });
    return back();
  }
  jar.set(
    cookieName(APPS_COOKIE, c.secureCookies, true),
    seal({ app: app.id, account: started.externalAccountId }, c.cookieKey, 900),
    { httpOnly: true, secure: c.secureCookies, sameSite: "lax", path: "/api/apps", maxAge: 900 },
  );
  return NextResponse.redirect(started.url, { headers: { "cache-control": "no-store" } });
}
