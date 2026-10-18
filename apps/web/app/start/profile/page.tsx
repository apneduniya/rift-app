import type { Metadata } from "next";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProfileView } from "@/lib/profile";
import { stepNumber } from "@/lib/steps";
import { Lead, Loading, Screen, Title } from "../../_components/ui";
import { ProfileReview } from "../../profile/_components/profile-review";
import { saveProfileStep, skipProfile } from "../actions";

export const metadata: Metadata = { title: "What I learned" };

/**
 * Flow A step 5, "Here is what I learned" (ADR-0023): the profile Otie built from this person's
 * own mail and calendars, a source for each line, and suggested automations. They confirm, fix
 * or remove each item; Save adds children to the family step and starts the automations. The
 * scan may still be running: they can carry on, and Home says when it's ready.
 */
export default function ProfilePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Profile />
    </Suspense>
  );
}

async function Profile() {
  const p = await requireStep("profile");
  const view = await getProfileView(db(), p.userId);
  return (
    <Screen step={stepNumber(p.role, "profile")}>
      <Title>Here is what I learned</Title>
      <Lead>
        From your mail and calendars, so you don&rsquo;t have to type it. Say yes to what&rsquo;s
        right, fix what isn&rsquo;t.
      </Lead>
      <ProfileReview
        view={view}
        onSave={saveProfileStep}
        onSkip={skipProfile}
        saveLabel="Save and continue"
      />
    </Screen>
  );
}
