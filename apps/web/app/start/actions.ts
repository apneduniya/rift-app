"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { config } from "@/lib/config";
import {
  clearSignupCookies,
  getPendingEmail,
  getSignupName,
  setPendingEmail,
  setSessionCookie,
  setSignupName,
} from "@/lib/dal";
import { db } from "@/lib/db";
import { sendSignInCode } from "@/lib/email";
import {
  cleanName,
  createSession,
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
  if (formData.get("via") === "email") redirect("/start/email");
  return { error: null, go: "/api/oauth/google/start" };
}

export type EmailState =
  | { phase: "email"; error: string | null }
  | { phase: "code"; email: string; devCode: string | null; error: string | null };

const Intent = z.enum(["send", "verify", "change"]);

/** Email sign-in: send a 6-digit code, then check it and sign in (creating the account if new). */
export async function emailStep(prev: EmailState, formData: FormData): Promise<EmailState> {
  const intent = Intent.safeParse(formData.get("intent"));
  if (!intent.success) return { phase: "email", error: null };

  if (intent.data === "change") return { phase: "email", error: null };

  const c = config();
  if (intent.data === "send") {
    const email = normalizeEmail(String(formData.get("email") ?? ""));
    if (!email) return { phase: "email", error: "That email address doesn't look right." };
    const issued = await startEmailSignIn(db(), email, c.codeHashKey);
    if (!issued)
      return {
        phase: "email",
        error: "Too many codes for this address. Please wait an hour and try again.",
      };
    const sent = await sendSignInCode(email, issued.code);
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
  const code = String(formData.get("code") ?? "");
  if (!(await verifyEmailCode(db(), email, code, c.codeHashKey))) {
    return {
      phase: "code",
      email,
      devCode: prev.phase === "code" ? prev.devCode : null,
      error: "That code didn't work. Check it, or send a new one.",
    };
  }
  const result = await signIn(db(), { provider: "email", email }, await getSignupName());
  await setSessionCookie(await createSession(db(), result.userId));
  await clearSignupCookies();
  const progress = await getProgress(db(), result.userId);
  redirect(progress ? pathFor(progress) : "/");
}
