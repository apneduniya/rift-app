import { type NextRequest, NextResponse } from "next/server";
import { readConnectLink, readPlanLink } from "@/lib/chat-connect";
import { config } from "@/lib/config";

/**
 * A "connect your calendar" link Rift sent in chat. Opening it starts nothing (WhatsApp's link
 * preview opens it too, and a link can be forwarded): it goes to the confirm page, which says
 * whose Otie it is and starts the sign-in only on Continue (OT-011).
 */
export async function GET(_req: NextRequest, ctx: RouteContext<"/c/[token]">) {
  const { token } = await ctx.params;
  const c = config();
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  // "Reconnect your AI plan" links open the reconnect page instead.
  if (readPlanLink(token))
    return NextResponse.redirect(new URL(`/reconnect/${token}`, c.publicUrl), { headers });
  const link = readConnectLink(token);
  if (!link.ok)
    return NextResponse.redirect(new URL(`/connected?state=${link.reason}`, c.publicUrl), {
      headers,
    });
  return NextResponse.redirect(new URL(`/c/${token}/confirm`, c.publicUrl), { headers });
}
