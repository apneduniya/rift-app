import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { config, googleSignIn } from "@/lib/config";
import { db } from "@/lib/db";
import { getProgress, pathFor } from "@/lib/onboarding";
import { Lead, Loading, Notice, Screen, Title } from "../_components/ui";
import { StartForm } from "./start-form";

export const metadata: Metadata = { title: "Get started" };

/** Step 1 — You: first name, then "Continue with Google" or "Use email instead". */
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
  const notice =
    error === "cancelled"
      ? "No problem. Try Google again, or use your email instead."
      : error === "failed"
        ? "Something went wrong with Google. Please try again."
        : null;
  return (
    <Screen step={1}>
      <Title>What should Rift call you?</Title>
      <Lead>Setup takes about three minutes.</Lead>
      {notice && <Notice className="mt-6">{notice}</Notice>}
      <StartForm google={googleSignIn(config())} />
    </Screen>
  );
}
