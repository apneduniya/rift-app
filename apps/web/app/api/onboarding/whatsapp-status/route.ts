import { NextResponse } from "next/server";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress } from "@/lib/onboarding";

/** S4 polls this until the gateway has bound the number (the person sent the code). Read-only. */
export async function GET(): Promise<NextResponse> {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "signed out" }, { status: 401 });
  const p = await getProgress(db(), userId);
  return NextResponse.json(
    { linked: Boolean(p?.whatsappLinked && p.status === "active") },
    { headers: { "cache-control": "no-store" } },
  );
}
