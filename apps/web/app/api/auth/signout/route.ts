import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { endSession } from "@/lib/dal";
import { sameOrigin } from "@/lib/request";

/**
 * Sign out (ADR-0011): the session is revoked server-side, then the cookie is cleared. With
 * `scope=everywhere`, every session of this account is revoked. Same-origin POSTs only (CSRF).
 */
export async function POST(request: Request): Promise<NextResponse> {
  const c = config();
  if (!sameOrigin(request.headers, c.publicUrl))
    return new NextResponse("Forbidden", { status: 403 });
  const form = await request.formData().catch(() => null);
  await endSession(form?.get("scope") === "everywhere" ? "everywhere" : "this");
  return NextResponse.redirect(new URL("/", c.publicUrl), { status: 303 });
}
