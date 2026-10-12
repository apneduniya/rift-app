"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { config, googleSignIn } from "@/lib/config";
import {
  getPendingEmail,
  getPendingGoogle,
  getSignupName,
  requestIp,
  setPendingEmail,
  setSignupName,
  startSession,
} from "@/lib/dal";
import { db } from "@/lib/db";
import { sendSignInCode } from "@/lib/email";
import {
  allowAttempt,
  cleanName,
  EMAIL_CODE_TTL_SECONDS,
  getProgress,
  normalizeEmail,
  pathFor,
  signIn,
  startEmailSignIn,
  verifyEmailCode,
} from "@/lib/onboarding";

export interface StartState {
  error: string | null;
  /** A full-page navigation for the browser (Google's sign-in starts at a route handler). */
  go?: string;
}

/** Step 1: first name, then Google or email. Server Actions validate everything again. */
export async function begin(_prev: StartState, formData: FormData): Promise<StartState> {
  const name = cleanName(String(formData.get("name") ?? ""));
  if (!name) return { error: "Please tell us your first name." };
  await setSignupName(name);
  if (formData.get("via") === "email" || !googleSignIn(config())) redirect("/start/email");
  return { error: null, go: "/api/oauth/google/start" };
}

export type EmailState =
  | { phase: "email"; error: string | null }
  | { phase: "code"; email: string; devCode: string | null; error: string | null };

const Intent = z.enum(["send", "verify", "change"]);

const TOO_MANY = "Too many tries. Please wait a few minutes and try again.";

/**
 * Email sign-in: send a 6-digit code, then check it and sign in — to the account that already
 * has this verified address (Google or email), or a new one. The answer is the same whether or
 * not an account exists. Limited per IP and per address.
 */
export async function emailStep(prev: EmailState, formData: FormData): Promise<EmailState> {
  const intent = Intent.safeParse(formData.get("intent"));
  if (!intent.success) return { phase: "email", error: null };

  if (intent.data === "change") return { phase: "email", error: null };

  const c = config();
  const ip = await requestIp();
  if (intent.data === "send") {
    const email = normalizeEmail(String(formData.get("email") ?? ""));
    if (!email) return { phase: "email", error: "That email address doesn't look right." };
    if (!(await allowAttempt(db(), c.codeHashKey, "codeSendIp", ip)))
      return { phase: "email", error: TOO_MANY };
    const issued = await startEmailSignIn(db(), email, c.codeHashKey);
    if (!issued)
      return {
        phase: "email",
        error: "Too many codes for this address. Please wait an hour and try again.",
      };
    const sent = await sendSignInCode(email, issued.code, EMAIL_CODE_TTL_SECONDS / 60);
    if (!sent.sent)
      return {
        phase: "email",
        error: "Email sign-in isn't available yet. Please continue with Google.",
      };
    await setPendingEmail(email);
    return { phase: "code", email, devCode: sent.devCode, error: null };
  }

  const email = await getPendingEmail();
  if (!email) return { phase: "email", error: "That took too long. Please start again." };
  const devCode = prev.phase === "code" ? prev.devCode : null;
  if (
    !(await allowAttempt(db(), c.codeHashKey, "codeVerifyIp", ip)) ||
    !(await allowAttempt(db(), c.codeHashKey, "codeVerifyEmail", email))
  )
    return { phase: "code", email, devCode, error: TOO_MANY };
  const code = String(formData.get("code") ?? "");
  if (!(await verifyEmailCode(db(), email, code, c.codeHashKey))) {
    return {
      phase: "code",
      email,
      devCode,
      error: "That code didn't work. Check it, or send a new one.",
    };
  }
  const name = await getSignupName();
  let result = await signIn(db(), { provider: "email", email }, name);
  // A Google sign-in was waiting for this address to be confirmed: the code proves it, so the
  // Google account joins the same Rift account.
  const google = await getPendingGoogle();
  if (result && google && google.email.trim().toLowerCase() === email) {
    result = await signIn(
      db(),
      { provider: "google", subject: google.subject, email, emailVerified: true },
      name ?? google.name,
    );
  }
  if (!result) return { phase: "email", error: "This account was deleted." };
  await startSession(result.userId);
  const progress = await getProgress(db(), result.userId);
  redirect(progress ? pathFor(progress) : "/");
}
