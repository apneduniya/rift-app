import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { setPendingJoin } from "@/lib/dal";
import { emailSignIn } from "@/lib/email-signin";
import { cleanInviteToken } from "@/lib/family";
import { signInStart } from "@/lib/join-signin";
import { sameOrigin } from "@/lib/request";
import { googleSignIn, microsoftSignIn } from "@/lib/config";

/**
 * "Accept with Google / Microsoft / email" before signing in: the invite token waits in a signed,
 * httpOnly cookie (30 minutes) and the person goes to that sign-in (OT-058: email too). Same-origin POSTs only (CSRF):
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
  const form = await request.formData().catch(() => null);
  const start = signInStart(form?.get("via"), {
    google: googleSignIn(c),
    microsoft: microsoftSignIn(c),
    email: emailSignIn(),
  });
  // A sign-in that's off: nothing is saved, and the invite page shows the ones that are on.
  if (!start) return NextResponse.redirect(new URL(`/join/${token}`, c.publicUrl), { status: 303 });
  await setPendingJoin(token);
  return NextResponse.redirect(new URL(start, c.publicUrl), {
    status: 303,
    headers: { "cache-control": "no-store" },
  });
}
