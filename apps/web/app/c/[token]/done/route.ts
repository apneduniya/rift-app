import { type NextRequest, NextResponse } from "next/server";
import { errorKind, logAppEvent } from "@/lib/app-log";
import {
  activeAccount,
  finishChatConnect,
  newMissingScopeAccount,
  readConnectLink,
} from "@/lib/chat-connect";
import { config } from "@/lib/config";
import { connector } from "@/lib/connector";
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
    if (!account) {
      // Connected without the permission it exists for: drop it at Composio and say why, as the
      // portal callback does (review bot on #73).
      const partial = await newMissingScopeAccount(db(), claims.userId, app.toolkit);
      if (!partial) return result(`state=cancelled&app=${app.id}`);
      logAppEvent("app_connect_missing_scope", { userId: claims.userId, toolkit: app.toolkit });
      await connector()
        .remove(partial)
        .catch((error: unknown) =>
          logAppEvent("app_connect_failed", {
            userId: claims.userId,
            toolkit: app.toolkit,
            stage: "remove",
            error: errorKind(error),
          }),
        );
      return result(`state=permissions&app=${app.id}`);
    }
    await finishChatConnect(db(), claims, app, account);
    return result(`state=ok&app=${app.id}`);
  } catch {
    return result(`state=unavailable&app=${app.id}`);
  }
}
