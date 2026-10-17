import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { setPendingJoin } from "@/lib/dal";
import { cleanInviteToken } from "@/lib/family";

/**
 * "Accept with Google / Microsoft" before signing in: the invite token waits in a signed,
 * httpOnly cookie (30 minutes) and the person goes to sign-in. Nothing is redeemed here: the
 * sign-in callback redeems it for the verified, signed-in person, in one transaction.
 */
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/join/[token]/accept">,
): Promise<NextResponse> {
  const c = config();
  const token = cleanInviteToken((await ctx.params).token);
  if (!token) return NextResponse.redirect(new URL("/", c.publicUrl));
  await setPendingJoin(token);
  const microsoft = request.nextUrl.searchParams.get("via") === "microsoft";
  return NextResponse.redirect(
    new URL(microsoft ? "/api/oauth/microsoft/start" : "/api/oauth/google/start", c.publicUrl),
    { headers: { "cache-control": "no-store" } },
  );
}
