import { suppressEmail, withSystem } from "@rift/db";
import { verifyResendWebhook, WebhookSignatureError } from "@rift/email";
import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { db } from "@/lib/db";

/**
 * Resend delivery webhook (ADR-0011: verify → persist → 2xx). Hard bounces, complaints and
 * Resend suppressions mark the address undeliverable, so reminder emails skip it. The signature
 * is checked on the raw body before anything is read; without a configured secret this route
 * does not exist.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const c = config();
  if (!c.email.webhookSecret || !c.email.resendApiKey)
    return new NextResponse("Not found", { status: 404 });
  const payload = await request.text();
  if (payload.length > 256 * 1024) return new NextResponse("Too large", { status: 413 });
  let event;
  try {
    event = verifyResendWebhook({
      payload,
      headers: {
        id: request.headers.get("svix-id"),
        timestamp: request.headers.get("svix-timestamp"),
        signature: request.headers.get("svix-signature"),
      },
      secret: c.email.webhookSecret,
      apiKey: c.email.resendApiKey,
    });
  } catch (error) {
    if (error instanceof WebhookSignatureError)
      return new NextResponse("Bad signature", { status: 401 });
    throw error;
  }
  if (event.kind === "undeliverable") {
    const { reason } = event;
    await withSystem(db(), async (tx) => {
      for (const address of event.addresses) await suppressEmail(tx, address, reason);
    });
  }
  return NextResponse.json({ ok: true });
}
