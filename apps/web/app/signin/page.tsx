import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { config, googleSignIn, microsoftSignIn } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { returnPage, returnPath } from "@/lib/names";
import { getProgress, landingPath } from "@/lib/onboarding";
import { SignInButtons } from "../_components/sign-in-buttons";
import { GatePage } from "../_components/onboarding";
import { Loading, Notice } from "../_components/ui";

export const metadata: Metadata = { title: "Sign in" };

/**
 * Sign in again (or come back from a cancelled sign-in), as the approved gate card (row G1,
 * prototype `portal.html#/signin`). New families start at /start.
 */
export default function SignInPage({ searchParams }: PageProps<"/signin">) {
  return (
    <Suspense fallback={<Loading />}>
      <SignIn searchParams={searchParams} />
    </Suspense>
  );
}

async function SignIn({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = returnPage(params["next"]);
  const userId = await currentUserId();
  if (userId) {
    if (next) redirect(returnPath(next));
    const progress = await getProgress(db(), userId);
    if (progress) redirect(landingPath(progress));
  }
  const error = params["error"];
  const notice =
    error === "cancelled"
      ? "No problem. Try again when you're ready."
      : error === "failed"
        ? "Something went wrong signing in. Please try again."
        : null;
  const c = config();

  return (
    <GatePage
      title="Welcome back"
      sub="Sign in the way you did when you set up Otie."
      pose="wave"
      line={next ? "Sign in, and I'll take you straight back." : null}
    >
      {notice && <Notice className="mb-5">{notice}</Notice>}
      <SignInButtons
        google={googleSignIn(c)}
        microsoft={microsoftSignIn(c)}
        email={emailSignIn()}
        next={next}
      />
      <p className="mt-5 text-[14px] text-muted">
        New to Otie?{" "}
        <a
          className="inline-flex min-h-11 items-center font-semibold text-sky-ink underline-offset-[3px] hover:underline"
          href="/start"
        >
          Start your family space
        </a>
      </p>
    </GatePage>
  );
}
