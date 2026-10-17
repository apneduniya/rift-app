import "server-only";
import { randomInt } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { type Database, hashCode, issueEmailCode, redeemEmailCode, withSystem } from "@rift/db";
import { type EmailSender, pickSender, signInCodeEmail } from "@rift/email";
import { config } from "./config";

/**
 * "Continue with email" (kept alongside Google and Microsoft until their app registrations exist;
 * Adarsh, 2026-10-18): a 6-digit code to the address, single use, 10 minutes. Only hashes of the
 * address and code are stored. Nothing here logs an address or a code.
 */
export const EMAIL_CODE_TTL_SECONDS = 10 * 60;

const emailHash = (email: string, key: string) => hashCode(`email:${email}`, key);

export async function startEmailSignIn(
  db: Database,
  email: string,
  key: string,
): Promise<{ code: string } | null> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const ok = await withSystem(db, (tx) =>
    issueEmailCode(tx, {
      id: uuidv7(),
      emailHash: emailHash(email, key),
      codeHash: hashCode(`email-code:${code}`, key),
      ttlSeconds: EMAIL_CODE_TTL_SECONDS,
    }),
  );
  return ok ? { code } : null;
}

export async function verifyEmailCode(
  db: Database,
  email: string,
  code: string,
  key: string,
): Promise<boolean> {
  const digits = code.replace(/\D/g, "");
  if (digits.length !== 6) return false;
  return withSystem(db, (tx) =>
    redeemEmailCode(tx, emailHash(email, key), hashCode(`email-code:${digits}`, key)),
  );
}

const g = globalThis as typeof globalThis & { otieEmailSender?: EmailSender | null };

/** Resend with a key; the dev outbox in development; none in production without a key. */
export function emailSender(): EmailSender | null {
  if (g.otieEmailSender !== undefined) return g.otieEmailSender;
  const c = config();
  g.otieEmailSender = pickSender({
    resendApiKey: c.email.resendApiKey ?? undefined,
    from: c.email.from,
    production: c.production,
    devOutboxDir: c.email.devOutboxDir,
  });
  return g.otieEmailSender;
}

/** Email sign-in is offered only where a code can actually be delivered. */
export const emailSignIn = (): boolean => emailSender() !== null;

export type SendResult = { sent: true; devCode: string | null } | { sent: false };

/** Sends the code. In development (dev outbox) the code is also returned to show on screen. */
export async function sendSignInCode(email: string, code: string): Promise<SendResult> {
  const sender = emailSender();
  if (!sender) return { sent: false };
  try {
    await sender.send(signInCodeEmail({ to: email, code, minutes: EMAIL_CODE_TTL_SECONDS / 60 }));
  } catch {
    return { sent: false };
  }
  return { sent: true, devCode: sender.kind === "dev" ? code : null };
}
