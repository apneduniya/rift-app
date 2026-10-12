import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { exportMyData } from "@/lib/onboarding";
import { sameOrigin } from "@/lib/request";

/** "Download my data" (ADR-0015 §8): the signed-in person's account data as JSON. */
export async function POST(request: Request): Promise<NextResponse> {
  const c = config();
  if (!sameOrigin(request.headers, c.publicUrl))
    return new NextResponse("Forbidden", { status: 403 });
  const userId = await currentUserId();
  if (!userId) return NextResponse.redirect(new URL("/signin", c.publicUrl), { status: 303 });
  const data = await exportMyData(db(), userId);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": 'attachment; filename="rift-account.json"',
      "cache-control": "no-store",
    },
  });
}
