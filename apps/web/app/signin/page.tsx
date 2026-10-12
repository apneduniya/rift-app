import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, pathFor } from "@/lib/onboarding";
import { GoogleButton } from "../_components/google-button";
import { ButtonLink, Footer, Lead, Loading, Screen, Small, Title } from "../_components/ui";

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
        <div className="space-y-3">
          <GoogleButton href="/api/oauth/google/start">Continue with Google</GoogleButton>
          <ButtonLink href="/start/email" variant="secondary">
            Use email instead
          </ButtonLink>
        </div>
      }
    >
      <Title>Welcome back</Title>
      <Lead>Sign in the way you did when you set up Rift.</Lead>
      {notice && (
        <p role="status" className="mt-5 rounded-2xl bg-warn-bg p-4 text-base">
          {notice}
        </p>
      )}
      <Small className="mt-6">
        New to Rift?{" "}
        <a className="font-medium text-brand underline underline-offset-4" href="/start">
          Get started
        </a>
      </Small>
      <Footer />
    </Screen>
  );
}
