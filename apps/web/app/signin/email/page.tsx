import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { getProgress, pathFor } from "@/lib/onboarding";
import { Loading, Screen } from "../../_components/ui";
import { EmailForm } from "./email-form";

export const metadata: Metadata = { title: "Continue with email" };

/** "Continue with email": a 6-digit code instead of Google or Microsoft. */
export default function EmailSignInPage() {
  return (
    <Suspense fallback={<Loading />}>
      <EmailSignIn />
    </Suspense>
  );
}

async function EmailSignIn() {
  const userId = await currentUserId();
  if (userId) {
    const progress = await getProgress(db(), userId);
    if (progress) redirect(pathFor(progress));
  }
  if (!emailSignIn()) redirect("/signin");
  return (
    <Screen>
      <EmailForm />
    </Screen>
  );
}
