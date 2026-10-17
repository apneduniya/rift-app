import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { config, googleSignIn, microsoftSignIn } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { getProgress, pathFor } from "@/lib/onboarding";
import { SignInButtons } from "../_components/sign-in-buttons";
import { Lead, Loading, Notice, Screen, Small, Title } from "../_components/ui";

export const metadata: Metadata = { title: "Start your family space" };

/**
 * Flow A step 1: what Otie is, and the way in — Google or Microsoft (one tap replaces the name,
 * email and code screens). A signed-in person goes to their own step.
 */
export default function StartPage({ searchParams }: PageProps<"/start">) {
  return (
    <Suspense fallback={<Loading />}>
      <Start searchParams={searchParams} />
    </Suspense>
  );
}

async function Start({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const userId = await currentUserId();
  if (userId) {
    const progress = await getProgress(db(), userId);
    if (progress) redirect(pathFor(progress));
  }
  const error = (await searchParams)["error"];
  const c = config();
  return (
    <Screen
      step={{ n: 1, of: 9 }}
      actions={
        <SignInButtons
          google={googleSignIn(c)}
          microsoft={microsoftSignIn(c)}
          email={emailSignIn()}
        />
      }
    >
      <Title>Start your family space</Title>
      <Lead>
        One chat for each of you. One page for each child. Your week and your trips, always up to
        date.
      </Lead>
      {error === "cancelled" && (
        <Notice className="mt-6">No problem. Try again when you&rsquo;re ready.</Notice>
      )}
      {error === "failed" && (
        <Notice className="mt-6">Something went wrong signing in. Please try again.</Notice>
      )}
      <Small className="mt-8">
        You&rsquo;ll be your family&rsquo;s admin. You can invite your partner and your children
        next. Otie only gets your name and email from Google or Microsoft, or just your email
        address.
      </Small>
    </Screen>
  );
}
