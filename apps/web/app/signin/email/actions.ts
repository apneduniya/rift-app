"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { config } from "@/lib/config";
import { getPendingEmail, requestIp, setPendingEmail } from "@/lib/dal";
import { db } from "@/lib/db";
import { sendSignInCode, startEmailSignIn, verifyEmailCode } from "@/lib/email-signin";
import { returnPage } from "@/lib/names";
import { allowAttempt, cleanName, normalizeEmail } from "@/lib/onboarding";
import { finishSignIn } from "@/lib/signin";

export type EmailState =
  | { phase: "email"; error: string | null }
  | { phase: "code"; email: string; devCode: string | null; error: string | null };

const Intent = z.enum(["send", "verify", "change"]);
const TOO_MANY = "Too many tries. Please wait a few minutes and try again.";

/**
 * "Continue with email": send a 6-digit code, then check it and sign in through the same path as
 * Google and Microsoft (one account per verified address, invites, a family for someone starting
 * out). The answer is the same whether or not an account exists. Limited per IP and per address.
 */
export async function emailStep(prev: EmailState, formData: FormData): Promise<EmailState> {
  const intent = Intent.safeParse(formData.get("intent"));
  if (!intent.success || intent.data === "change") return { phase: "email", error: null };

  const c = config();
  const ip = await requestIp();
  if (intent.data === "send") {
    const email = normalizeEmail(String(formData.get("email") ?? ""));
    if (!email) return { phase: "email", error: "That email address doesn't look right." };
    const name = cleanName(String(formData.get("name") ?? ""));
    if (!(await allowAttempt(db(), c.codeHashKey, "codeSendIp", ip)))
      return { phase: "email", error: TOO_MANY };
    const issued = await startEmailSignIn(db(), email, c.codeHashKey);
    if (!issued)
      return {
        phase: "email",
        error: "Too many codes for this address. Please wait an hour and try again.",
      };
    const sent = await sendSignInCode(email, issued.code);
    if (!sent.sent)
      return { phase: "email", error: "We couldn't send the email. Please try again shortly." };
    await setPendingEmail(email, name);
    return { phase: "code", email, devCode: sent.devCode, error: null };
  }

  const pending = await getPendingEmail();
  if (!pending) return { phase: "email", error: "That took too long. Please start again." };
  const { email, name } = pending;
  const devCode = prev.phase === "code" ? prev.devCode : null;
  if (
    !(await allowAttempt(db(), c.codeHashKey, "codeVerifyIp", ip)) ||
    !(await allowAttempt(db(), c.codeHashKey, "codeVerifyEmail", email))
  )
    return { phase: "code", email, devCode, error: TOO_MANY };
  if (!(await verifyEmailCode(db(), email, String(formData.get("code") ?? ""), c.codeHashKey))) {
    return {
      phase: "code",
      email,
      devCode,
      error: "That code didn't work. Check it, or send a new one.",
    };
  }
  // The code proves the address, so it is a verified identity like Google's or Microsoft's. The
  // page to return to is an allowlisted name, checked again here (a form field is user input).
  const to = await finishSignIn(
    { provider: "email", subject: email, email, emailVerified: true },
    name,
    returnPage(formData.get("next")),
  );
  if (!to) return { phase: "email", error: "This account was deleted." };
  redirect(to);
}
