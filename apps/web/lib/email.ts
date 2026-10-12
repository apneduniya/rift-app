import "server-only";
import { config } from "./config";

/**
 * Sends the email sign-in code. No email provider is chosen yet (needs an ADR), so only the
 * development sender exists: it logs the code and the page shows it. Deployed environments
 * without a sender report email sign-in as unavailable rather than pretending to send.
 */
export type SendResult = { sent: true; devCode: string | null } | { sent: false };

export async function sendSignInCode(email: string, code: string): Promise<SendResult> {
  if (config().devEmailCodes) {
    // Development only: fictional addresses, no real email is sent.
    process.stdout.write(`[dev email] sign-in code for ${email}: ${code}\n`);
    return { sent: true, devCode: code };
  }
  return { sent: false };
}
