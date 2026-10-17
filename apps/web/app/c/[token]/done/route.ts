import { type NextRequest, NextResponse } from "next/server";
import { activeAccount, finishChatConnect, readConnectLink } from "@/lib/chat-connect";
import { config } from "@/lib/config";
import { db } from "@/lib/db";

/**
 * Back from Composio. Query parameters are not trusted: the user and app come from the signed
 * link, and the account is whatever Composio reports live for that user and toolkit.
 */
export async function GET(_req: NextRequest, ctx: RouteContext<"/c/[token]/done">) {
  const { token } = await ctx.params;
  const c = config();
  const result = (q: string) =>
    NextResponse.redirect(new URL(`/connected?${q}`, c.publicUrl), {
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  const link = readConnectLink(token, true);
  if (!link.ok) return result(`state=${link.reason}`);
  const { claims, app } = link;
  try {
    // Another account: only a connection Rift doesn't have yet counts as the new one.
    const account = await activeAccount(db(), claims.userId, app.toolkit, 6, {
      onlyNew: claims.another === true,
    });
    if (!account) return result(`state=cancelled&app=${app.id}`);
    await finishChatConnect(db(), claims, app, account);
    return result(`state=ok&app=${app.id}`);
  } catch {
    return result(`state=unavailable&app=${app.id}`);
  }
}
