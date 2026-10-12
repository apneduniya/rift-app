import { stopSetupReminders, withSystem } from "@rift/db";
import { readUnsubscribeToken } from "@rift/email";
import { type NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { db } from "@/lib/db";

/**
 * "Stop reminders" (RFC 8058). POST is the one-click unsubscribe mail clients send (body
 * `List-Unsubscribe=One-Click`) and the confirm button on /email/unsubscribe: no cookie or Origin
 * needed, the signed token is the authority, and repeating it is harmless. GET never
 * unsubscribes (link scanners prefetch): it shows the confirm page.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const c = config();
  const userId = c.email.linkKey
    ? readUnsubscribeToken(request.nextUrl.searchParams.get("t"), c.email.linkKey)
    : null;
  if (!userId) return new NextResponse("Invalid link", { status: 400 });
  const form = await request.formData().catch(() => null);
  await withSystem(db(), (tx) => stopSetupReminders(tx, userId));
  // From our own confirm page: show the result. A mail client's one-click POST just gets 200.
  if (form?.get("from") === "page")
    return NextResponse.redirect(new URL("/email/unsubscribe?done=1", c.publicUrl), {
      status: 303,
    });
  return new NextResponse(null, { status: 200 });
}

export function GET(request: NextRequest): NextResponse {
  const t = request.nextUrl.searchParams.get("t") ?? "";
  return NextResponse.redirect(
    new URL(`/email/unsubscribe?${new URLSearchParams({ t }).toString()}`, config().publicUrl),
  );
}
