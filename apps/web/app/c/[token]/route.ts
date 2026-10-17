import { type NextRequest, NextResponse } from "next/server";
import {
  activeAccount,
  finishChatConnect,
  readConnectLink,
  readPlanLink,
} from "@/lib/chat-connect";
import { config } from "@/lib/config";
import { connector } from "@/lib/connector";
import { db } from "@/lib/db";

/**
 * A "connect your calendar" link Rift sent in chat: straight to Composio's hosted sign-in for
 * this user and app, then back to `done`. Already connected → straight to the result page.
 */
export async function GET(_req: NextRequest, ctx: RouteContext<"/c/[token]">) {
  const { token } = await ctx.params;
  const c = config();
  const result = (q: string) =>
    NextResponse.redirect(new URL(`/connected?${q}`, c.publicUrl), {
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  // "Reconnect your AI plan" links open the reconnect page instead.
  if (readPlanLink(token))
    return NextResponse.redirect(new URL(`/reconnect/${token}`, c.publicUrl));
  const link = readConnectLink(token);
  if (!link.ok) return result(`state=${link.reason}`);
  const { claims, app } = link;
  try {
    // Asked for another account: always go to sign-in, never reuse the one already connected.
    const existing = claims.another ? null : await activeAccount(db(), claims.userId, app.toolkit);
    if (existing) {
      await finishChatConnect(db(), claims, app, existing);
      return result(`state=ok&app=${app.id}`);
    }
    const started = await connector().start(
      claims.userId,
      app.toolkit,
      `${c.publicUrl}/c/${token}/done`,
      { another: claims.another === true },
    );
    if (started.kind === "connected") {
      await finishChatConnect(db(), claims, app, started.externalAccountId);
      return result(`state=ok&app=${app.id}`);
    }
    return NextResponse.redirect(started.url, {
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  } catch {
    return result(`state=unavailable&app=${app.id}`);
  }
}
