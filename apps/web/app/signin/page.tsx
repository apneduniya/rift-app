import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { config, googleSignIn, microsoftSignIn } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { RETURN_PAGES, returnPage } from "@/lib/names";
import { getProgress, landingPath } from "@/lib/onboarding";
import { SignInButtons } from "../_components/sign-in-buttons";
import { Lead, Loading, Notice, Screen, Title } from "../_components/ui";

export const metadata: Metadata = { title: "Sign in" };

/** Sign in again (or come back from a cancelled sign-in). New families start at /start. */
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
    if (next) redirect(RETURN_PAGES[next]);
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
    <Screen
      actions={
        <SignInButtons
          google={googleSignIn(c)}
          microsoft={microsoftSignIn(c)}
          email={emailSignIn()}
          next={next}
        />
      }
    >
      <Title>Welcome back</Title>
      <Lead>Sign in the way you did when you set up Otie.</Lead>
      {notice && <Notice className="mt-6">{notice}</Notice>}
      <p className="mt-6 text-[15px] text-muted">
        New to Otie?{" "}
        <a
          className="inline-flex min-h-11 items-center font-medium text-ink underline underline-offset-4"
          href="/start"
        >
          Start your family space
        </a>
      </p>
    </Screen>
  );
}
