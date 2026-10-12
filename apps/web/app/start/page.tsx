import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, pathFor } from "@/lib/onboarding";
import { Footer, Lead, Loading, Screen, Title } from "../_components/ui";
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
    <Screen step={1} texture="grid">
      <Title>Let&rsquo;s get you set up</Title>
      <Lead>It takes about three minutes. First, what should Rift call you?</Lead>
      {notice && (
        <p role="status" className="mt-5 rounded-2xl bg-warn-bg p-4 text-base">
          {notice}
        </p>
      )}
      <StartForm />
      <Footer />
    </Screen>
  );
}
