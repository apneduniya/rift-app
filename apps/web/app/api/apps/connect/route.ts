import { errorKind, logAppEvent } from "@/lib/app-log";
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { connectableApp, connectPath, connectPlan } from "@/lib/apps";
import { config } from "@/lib/config";
import { APPS_CALLBACK_PATH, connector } from "@/lib/connector";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { APPS_COOKIE, cookieName } from "@/lib/names";
import { recordAppConnection } from "@/lib/onboarding";
import { accountsReturnPath } from "@/lib/return-path";
import { seal } from "@/lib/seal";

/**
 * One-tap connect on step 3 (ADR-0019): asks Composio for a hosted sign-in link for this user
 * and app, remembers which connection we started in a signed cookie, and sends the person there.
 * The API key never leaves the server. `?app=google` connects Gmail, then Google Calendar
 * (`connectPlan`): the cookie names the app to start next, and the callback comes back here for it.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const plan = connectPlan(request.nextUrl.searchParams.get("app"));
  const app = connectableApp(plan.first);
  const next = connectableApp(plan.next)?.id ?? null;
  const jar = await cookies();
  const c = config();
  const userId = await currentUserId();
  if (!userId) return NextResponse.redirect(new URL("/signin", c.publicUrl));
  const path = await accountsReturnPath(db(), userId);
  const back = (q = "") => NextResponse.redirect(new URL(`${path}${q}`, c.publicUrl));
  if (!app) return back();

  // ?another=1: add a further account of this app, or reconnect one (Connections page).
  const another = request.nextUrl.searchParams.get("another") === "1";
  let started;
  try {
    started = await connector().start(userId, app.toolkit, `${c.publicUrl}${APPS_CALLBACK_PATH}`, {
      another,
    });
  } catch (error) {
    logAppEvent("app_connect_failed", {
      userId,
      toolkit: app.toolkit,
      stage: "start",
      error: errorKind(error),
    });
    return back(`?error=unavailable&app=${app.id}`);
  }
  if (started.kind === "connected") {
    await recordAppConnection(db(), userId, {
      toolkit: app.toolkit,
      externalAccountId: started.externalAccountId,
      status: "ok",
    });
    return next ? NextResponse.redirect(new URL(connectPath(next, another), c.publicUrl)) : back();
  }
  jar.set(
    cookieName(APPS_COOKIE, c.secureCookies, true),
    seal(
      { app: app.id, account: started.externalAccountId, ...(next ? { next, another } : {}) },
      c.cookieKey,
      900,
    ),
    { httpOnly: true, secure: c.secureCookies, sameSite: "lax", path: "/api/apps", maxAge: 900 },
  );
  return NextResponse.redirect(started.url, { headers: { "cache-control": "no-store" } });
}
