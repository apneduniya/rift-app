import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { returnPage, returnPath } from "@/lib/names";
import { getProgress, landingPath } from "@/lib/onboarding";
import { GateCard } from "../../_components/onboarding";
import { Loading } from "../../_components/ui";
import { EmailForm } from "./email-form";

export const metadata: Metadata = { title: "Continue with email" };

/**
 * "Continue with email": a 6-digit code instead of Google or Microsoft. Like them it carries
 * `?next=` (an allowlisted page name, never a URL) so signing in from a live page returns there.
 */
export default function EmailSignInPage({ searchParams }: PageProps<"/signin/email">) {
  return (
    <Suspense fallback={<Loading />}>
      <EmailSignIn searchParams={searchParams} />
    </Suspense>
  );
}

async function EmailSignIn({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = returnPage((await searchParams)["next"]);
  const userId = await currentUserId();
  if (userId) {
    if (next) redirect(returnPath(next));
    const progress = await getProgress(db(), userId);
    if (progress) redirect(landingPath(progress));
  }
  if (!emailSignIn()) redirect(next ? `/signin?next=${next}` : "/signin");
  return (
    <GateCard pose="mail">
      <EmailForm next={next} />
    </GateCard>
  );
}
