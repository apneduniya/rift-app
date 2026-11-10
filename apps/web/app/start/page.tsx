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
import { actionsClass, Notice, Small } from "../_components/ui";

export const metadata: Metadata = { title: "Start your family space" };

/**
 * Flow A step 1 (row O1, prototype `index.html?step=1`): the way in, Google, Microsoft or email.
 * The card on the right waits to fill in. A signed-in person goes to their own step.
 *
 * Otie, the title and the words are in the prerendered shell, so they paint with the first bytes
 * and the entrance motion starts once. Only what needs the request waits: whether someone is
 * signed in, the error from a cancelled sign-in, and which ways in this deployment has (its
 * environment, read at runtime). Behind one page-wide `<Loading />`, whenever the streamed part
 * came after the first paint (a phone network), the skeleton showed and React held it for its
 * ~300 ms reveal throttle, then the whole page jumped in under it: the stutter seen on phones.
 */
export default function StartPage({ searchParams }: PageProps<"/start">) {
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
      <Suspense fallback={null}>
        <SignInError searchParams={searchParams} />
      </Suspense>
      <Small className="mt-6 text-[14px] desk:text-center">
        You&rsquo;ll be your family&rsquo;s owner, and you can invite your partner, other adults and
        your children later in sign-up. Otie only gets your name and email from Google or Microsoft,
        or just your email address.
      </Small>
      <div className={actionsClass}>
        {/* One button's height kept free, so the copy above doesn't move when they arrive. */}
        <Suspense fallback={<div className="min-h-12" aria-busy="true" />}>
          <WaysIn />
        </Suspense>
      </div>
    </StartFrame>
  );
}

/** The ways in, once we know this person isn't signed in already (then: their own step). */
async function WaysIn() {
  const userId = await currentUserId();
  if (userId) {
    const progress = await getProgress(db(), userId);
    if (progress) redirect(pathFor(progress));
  }
  const c = config();
  // They can arrive after the rest has painted (React holds a late boundary until ~300 ms after
  // the first paint), so they rise in like `.otie-in` rather than pop in.
  return (
    <div className="animate-[rift-rise_0.47s_var(--ease-quint)_both]">
      <SignInButtons
        google={googleSignIn(c)}
        microsoft={microsoftSignIn(c)}
        email={emailSignIn()}
      />
    </div>
  );
}

async function SignInError({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const error = (await searchParams)["error"];
  if (error === "cancelled")
    return <Notice className="mt-6">No problem. Try again when you&rsquo;re ready.</Notice>;
  if (error === "failed")
    return <Notice className="mt-6">Something went wrong signing in. Please try again.</Notice>;
  return null;
}
