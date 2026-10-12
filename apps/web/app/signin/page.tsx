import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { config, googleSignIn } from "@/lib/config";
import { db } from "@/lib/db";
import { getProgress, pathFor } from "@/lib/onboarding";
import { GoogleButton } from "../_components/google-button";
import { Mail } from "lucide-react";
import { ButtonLink, Lead, Loading, Notice, Screen, Title } from "../_components/ui";

export const metadata: Metadata = { title: "Sign in" };

/** Sign in again (or come back from a cancelled Google screen). New people start at /start. */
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
  const userId = await currentUserId();
  if (userId) {
    const progress = await getProgress(db(), userId);
    if (progress) redirect(pathFor(progress));
  }
  const error = (await searchParams)["error"];
  const notice =
    error === "cancelled"
      ? "No problem. Try again when you're ready, or use your email instead."
      : error === "failed"
        ? "Something went wrong with Google. Please try again."
        : null;

  return (
    <Screen
      actions={
        googleSignIn(config()) ? (
          <>
            <GoogleButton href="/api/oauth/google/start">Continue with Google</GoogleButton>
            <ButtonLink href="/start/email" variant="quiet" className="mt-2 w-full">
              <Mail aria-hidden className="size-4" />
              Use email instead
            </ButtonLink>
          </>
        ) : (
          <ButtonLink href="/start/email">
            <Mail aria-hidden className="size-5" />
            Continue with email
          </ButtonLink>
        )
      }
    >
      <Title>Welcome back</Title>
      <Lead>
        {googleSignIn(config())
          ? "Sign in the way you did when you set up Rift."
          : "We'll email you a code to sign in."}
      </Lead>
      {notice && <Notice className="mt-6">{notice}</Notice>}
      <p className="mt-6 text-[15px] text-muted">
        New to Rift?{" "}
        <a
          className="inline-flex min-h-11 items-center font-medium text-brand underline-offset-4 hover:underline"
          href="/start"
        >
          Get started
        </a>
      </p>
    </Screen>
  );
}
