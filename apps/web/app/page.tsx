import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, pathFor } from "@/lib/onboarding";
import { Bubble, ButtonLink, Footer, Lead, Screen, Title } from "./_components/ui";

/** Signed-out home: what Rift is, and "Get started" (open sign-up, 2026-10-12). */
export default function Home() {
  return (
    <Screen
      texture="grid"
      actions={
        <div className="space-y-2">
          <ButtonLink href="/start">Get started</ButtonLink>
          <ButtonLink href="/signin" variant="quiet" className="w-full">
            I already have an account
          </ButtonLink>
        </div>
      }
    >
      <Suspense>
        <SignedInRedirect />
      </Suspense>
      <Title>Your family&rsquo;s assistant, right in WhatsApp</Title>
      <Lead>
        Rift keeps track of school notices, bills and plans, and reminds the right person at the
        right time. It runs on your own Claude or ChatGPT plan.
      </Lead>
      <div className="mt-8 space-y-2" aria-label="Example conversation">
        <Bubble from="me">Swim moved to Thursday 4pm. Remind Arjun to pack the kit?</Bubble>
        <Bubble from="rift">
          Done. I&rsquo;ll remind Arjun on Thursday at 3pm, and I&rsquo;ve moved it on your
          calendar.
        </Bubble>
      </div>
      <ul className="mt-8 space-y-2 text-[15px] text-muted">
        <li>Setup takes about three minutes.</li>
        <li>Rift only messages you after you message it.</li>
        <li>It asks before it sends, books or changes anything.</li>
      </ul>
      <Footer />
    </Screen>
  );
}

async function SignedInRedirect() {
  const userId = await currentUserId();
  if (!userId) return null;
  const progress = await getProgress(db(), userId);
  if (progress) redirect(pathFor(progress));
  return null;
}
