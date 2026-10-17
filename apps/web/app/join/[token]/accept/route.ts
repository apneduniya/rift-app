import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { setPendingJoin } from "@/lib/dal";
import { cleanInviteToken } from "@/lib/family";
import { sameOrigin } from "@/lib/request";

/**
 * "Accept with Google / Microsoft" before signing in: the invite token waits in a signed,
 * httpOnly cookie (30 minutes) and the person goes to sign-in. Same-origin POSTs only (CSRF):
 * the cookie decides which family the next sign-in joins, so another site must not set it.
 * Nothing is redeemed here: the sign-in callback redeems it for the verified, signed-in person,
 * in one transaction.
 */
export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/join/[token]/accept">,
): Promise<NextResponse> {
  const c = config();
  if (!sameOrigin(request.headers, c.publicUrl))
    return new NextResponse("Forbidden", { status: 403 });
  const token = cleanInviteToken((await ctx.params).token);
  if (!token) return NextResponse.redirect(new URL("/", c.publicUrl), { status: 303 });
  await setPendingJoin(token);
  const form = await request.formData().catch(() => null);
  const microsoft = form?.get("via") === "microsoft";
  return NextResponse.redirect(
    new URL(microsoft ? "/api/oauth/microsoft/start" : "/api/oauth/google/start", c.publicUrl),
    { status: 303, headers: { "cache-control": "no-store" } },
  );
}
