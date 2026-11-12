import type { Metadata } from "next";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProfileView } from "@/lib/profile";
import { stepNumber } from "@/lib/steps";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { SignUpCard } from "../_components/start-card";
import { ProfileReview } from "../../profile/_components/profile-review";
import { saveProfileStep, skipProfile } from "../actions";

export const metadata: Metadata = { title: "What I learned" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow A step 5, "Here is what I learned" (ADR-0023): the profile Otie built from this person's
 * own mail and calendars, a source for each line, and suggested automations. They confirm, fix
 * or remove each item; Save adds children to the family step and starts the automations. The
 * scan may still be running: they can carry on, and Home says when it's ready.
 */
export default function ProfilePage() {
  return <Profile />;
}

async function Profile() {
  const p = await requireStep("profile");
  const view = await getProfileView(db(), p.userId);
  return (
    <StartFrame
      step={stepNumber(p.role, "profile")}
      exit
      pose="mail"
      line="Only you see this until you say yes."
      card={<SignUpCard p={p} />}
    >
      <FilmHead
        title="Here is what I learned"
        sub="From your mail and calendars, so you don't have to type it. Say yes to what's right, fix what isn't."
      />
      <ProfileReview
        view={view}
        onSave={saveProfileStep}
        onSkip={skipProfile}
        saveLabel="Save and continue"
      />
    </StartFrame>
  );
}
