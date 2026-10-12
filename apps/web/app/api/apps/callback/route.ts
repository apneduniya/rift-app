import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { connectableApp } from "@/lib/apps";
import { config } from "@/lib/config";
import { connector } from "@/lib/connector";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { APPS_COOKIE } from "@/lib/names";
import { recordAppConnection } from "@/lib/onboarding";
import { unseal } from "@/lib/seal";

/**
 * Back from Composio's hosted sign-in. Query parameters are not trusted: the connection we
 * started is in the signed cookie, and its status is read from Composio for this user only.
 */
export async function GET(): Promise<NextResponse> {
  const jar = await cookies();
  const c = config();
  const back = (q = "") => NextResponse.redirect(new URL(`/onboarding/apps${q}`, c.publicUrl));
  const pending = unseal<{ app?: string; account?: string }>(
    jar.get(APPS_COOKIE)?.value,
    c.cookieKey,
  );
  jar.delete({ name: APPS_COOKIE, path: "/api/apps" });
  const userId = await currentUserId();
  if (!userId) return NextResponse.redirect(new URL("/signin", c.publicUrl));
  const app = connectableApp(pending?.app ?? null);
  if (!app || !pending?.account) return back();

  let status;
  try {
    status = (await connector().statuses(userId)).get(pending.account);
  } catch {
    return back(`?error=unavailable&app=${app.id}`);
  }
  if (!status || status.toolkit !== app.toolkit || status.status !== "ok") {
    return back(`?error=cancelled&app=${app.id}`);
  }
  await recordAppConnection(db(), userId, {
    toolkit: app.toolkit,
    externalAccountId: pending.account,
    status: "ok",
  });
  return back();
}
