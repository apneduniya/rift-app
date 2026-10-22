import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { loadOwnWhatsApp, parseAction, runOwnWhatsApp } from "@/lib/own-whatsapp";
import { sameOrigin } from "@/lib/request";

const NO_STORE = { "cache-control": "no-store" };

/**
 * Linked WhatsApp (ADR-0030), for the Connections page: GET every phone the person may see, each
 * with its QR or code while pairing (poll every 2–3 s) and its groups; POST one action as JSON:
 * `{action: "link", method: "qr" | "code", whose: "mine" | "child" | "other", childId, label,
 * number}` (`number` for a code only; never logged), `{action: "relink", linkId, method, number}`,
 * `{action: "pick", linkId, chatIds}` (the whole set), `{action: "unlink", linkId}`,
 * `{action: "delete", linkId, chatId}` (`null` = every chat on that phone).
 */
export async function GET(): Promise<NextResponse> {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "signed out" }, { status: 401 });
  return NextResponse.json(await loadOwnWhatsApp(db(), userId), { headers: NO_STORE });
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!sameOrigin(request.headers, config().publicUrl))
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "signed out" }, { status: 401 });
  const action = parseAction(await request.json().catch(() => null));
  if (!action) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const outcome = await runOwnWhatsApp(db(), userId, action);
  return NextResponse.json(outcome, { status: outcome.ok ? 200 : 409, headers: NO_STORE });
}
