import { NextResponse } from "next/server";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { settleWhatsAppStep } from "@/lib/onboarding";

/**
 * The WhatsApp step polls this until the gateway has bound the number (the person sent the code);
 * then the person moves on to their next step. Otherwise it says why the last code failed
 * (`expired`, or `taken`: the number is already linked to someone else).
 */
export async function GET(): Promise<NextResponse> {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "signed out" }, { status: 401 });
  return NextResponse.json(await settleWhatsAppStep(db(), userId), {
    headers: { "cache-control": "no-store" },
  });
}
