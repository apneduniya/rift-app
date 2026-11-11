import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { errorKind, logAppEvent } from "@/lib/app-log";
import { connectableApp, connectPath } from "@/lib/apps";
import { config } from "@/lib/config";
import { settleNewConnection } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { APPS_COOKIE, cookieName, expiredCookie } from "@/lib/names";
import { recordAppConnection } from "@/lib/onboarding";
import { accountsReturnPath } from "@/lib/return-path";
import { unseal } from "@/lib/seal";

/**
 * Back from Composio's hosted sign-in. Query parameters are not trusted: the connection we
 * started is in the signed cookie, and its status is read from Composio for this user only.
 */
export async function GET(): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  let path = "/start/accounts";
  const back = (q = "") => NextResponse.redirect(new URL(`${path}${q}`, c.publicUrl));
  const pending = unseal<{ app?: string; account?: string; next?: string; another?: boolean }>(
    jar.get(cookieName(APPS_COOKIE, c.secureCookies, true))?.value,
    c.cookieKey,
  );
  jar.set(
    expiredCookie(cookieName(APPS_COOKIE, c.secureCookies, true), c.secureCookies, "/api/apps"),
  );
  const userId = await currentUserId();
  if (!userId) return NextResponse.redirect(new URL("/signin", c.publicUrl));
  path = await accountsReturnPath(db(), userId);
  const app = connectableApp(pending?.app ?? null);
  if (!app || !pending?.account) return back();

  // The connection can finish a moment after Composio redirects back: wait up to ~5 s.
  let status;
  try {
    for (let i = 0; i < 6; i++) {
      status = (await connector().statuses(userId)).get(pending.account);
      if (status?.status !== "pending") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (error) {
    logAppEvent("app_connect_failed", {
      userId,
      toolkit: app.toolkit,
      stage: "status",
      error: errorKind(error),
    });
    return back(`?error=unavailable&app=${app.id}`);
  }
  if (status && status.toolkit === app.toolkit && status.missingScope) {
    // Connected, but the permission box was unticked on Google's screen: say so, keep nothing.
    // Its address can't label a row (only working rows are labelled), so a row kept here would
    // never be retired by the reconnect (review bot on #73): drop it at Composio instead.
    logAppEvent("app_connect_missing_scope", { userId, toolkit: app.toolkit });
    await connector()
      .remove(pending.account)
      .catch((error: unknown) =>
        logAppEvent("app_connect_failed", {
          userId,
          toolkit: app.toolkit,
          stage: "remove",
          error: errorKind(error),
        }),
      );
    return back(`?error=permissions&app=${app.id}`);
  }
  if (!status || status.toolkit !== app.toolkit || status.status !== "ok") {
    logAppEvent("app_connect_not_ok", {
      userId,
      toolkit: app.toolkit,
      status: status?.status ?? "missing",
      sameToolkit: status ? status.toolkit === app.toolkit : null,
    });
    return back(`?error=cancelled&app=${app.id}`);
  }
  logAppEvent("app_connected", { userId, toolkit: app.toolkit });
  await recordAppConnection(db(), userId, {
    toolkit: app.toolkit,
    externalAccountId: pending.account,
    status: "ok",
  });
  // Label it by address; a reconnect retires the connection it replaces. Best effort.
  await settleNewConnection(db(), connector(), userId, app.toolkit, pending.account).catch(
    () => null,
  );
  // "Add Google": Gmail is done, so straight on to Google Calendar (the cookie is signed).
  const next = connectableApp(pending.next ?? null);
  if (next)
    return NextResponse.redirect(
      new URL(connectPath(next.id, pending.another === true), c.publicUrl),
    );
  return back();
}
