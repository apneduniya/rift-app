import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { clearSessionCookie, currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { deleteAccount } from "@/lib/onboarding";
import { sameOrigin } from "@/lib/request";

/**
 * "Delete my account" (ADR-0015 §8): needs the word "delete" typed as confirmation. Every way in
 * closes at once (sessions, sign-in methods, WhatsApp link); the data purge follows separately.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const c = config();
  if (!sameOrigin(request.headers, c.publicUrl))
    return new NextResponse("Forbidden", { status: 403 });
  const userId = await currentUserId();
  if (!userId) return NextResponse.redirect(new URL("/signin", c.publicUrl), { status: 303 });
  const form = await request.formData().catch(() => null);
  const confirmed =
    String(form?.get("confirm") ?? "")
      .trim()
      .toLowerCase() === "delete";
  if (!confirmed)
    return NextResponse.redirect(new URL("/account?error=confirm", c.publicUrl), { status: 303 });
  await deleteAccount(db(), userId);
  await clearSessionCookie();
  return NextResponse.redirect(new URL("/?deleted=1", c.publicUrl), { status: 303 });
}
