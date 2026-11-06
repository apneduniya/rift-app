import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { config, googleSignIn, microsoftSignIn } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { getProgress, pathFor } from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import { FilmHead, StartCard, StartFrame } from "../_components/onboarding";
import { SignInButtons } from "../_components/sign-in-buttons";
import { actionsClass, Loading, Notice, Small } from "../_components/ui";

export const metadata: Metadata = { title: "Start your family space" };

/**
 * Flow A step 1 (row O1, prototype `index.html?step=1`): the way in, Google, Microsoft or email.
 * The card on the right waits to fill in. A signed-in person goes to their own step.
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
    <StartFrame
      step={stepNumber(null, "signin")}
      pose="peek"
      line="Hi, I'm Otie."
      card={<StartCard person={null} />}
    >
      <FilmHead
        title="Start your family space"
        sub="Sign in once. Then Otie walks you through the rest, one step at a time."
      />
      {error === "cancelled" && (
        <Notice className="mt-6">No problem. Try again when you&rsquo;re ready.</Notice>
      )}
      {error === "failed" && (
        <Notice className="mt-6">Something went wrong signing in. Please try again.</Notice>
      )}
      <Small className="mt-6 text-[14px] desk:text-center">
        You&rsquo;ll be your family&rsquo;s owner, and you can invite your partner, other adults and
        your children later in sign-up. Otie only gets your name and email from Google or Microsoft,
        or just your email address.
      </Small>
      <div className={actionsClass}>
        <SignInButtons
          google={googleSignIn(c)}
          microsoft={microsoftSignIn(c)}
          email={emailSignIn()}
        />
      </div>
    </StartFrame>
  );
}
