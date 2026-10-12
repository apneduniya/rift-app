import "server-only";
import { DevOutbox, type EmailSender, ResendSender, signInCodeEmail } from "@rift/email";
import { config } from "./config";

/**
 * Email from the portal (Resend, decided 2026-10-12). With `RESEND_API_KEY` codes are emailed.
 * Without it, development uses the dev outbox and shows the code on screen; a deployed portal
 * without a key reports email sign-in as unavailable rather than pretending to send. Nothing here
 * logs an address or a code.
 */
export type SendResult = { sent: true; devCode: string | null } | { sent: false };

const g = globalThis as typeof globalThis & { riftEmailSender?: EmailSender | null };

export function emailSender(): EmailSender | null {
  if (g.riftEmailSender !== undefined) return g.riftEmailSender;
  const c = config();
  g.riftEmailSender = c.email.resendApiKey
    ? new ResendSender(c.email.resendApiKey, c.email.from)
    : c.devEmailCodes
      ? new DevOutbox(c.email.devOutboxDir)
      : null;
  return g.riftEmailSender;
}

export async function sendSignInCode(
  email: string,
  code: string,
  minutes: number,
): Promise<SendResult> {
  const sender = emailSender();
  if (!sender) return { sent: false };
  try {
    await sender.send(signInCodeEmail({ to: email, code, minutes }));
  } catch {
    return { sent: false };
  }
  return { sent: true, devCode: sender.kind === "dev" ? code : null };
}
