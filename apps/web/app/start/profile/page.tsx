import { Sparkles } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { stepNumber } from "@/lib/steps";
import {
  actionsClass,
  buttonClass,
  Lead,
  Loading,
  Notice,
  Screen,
  Title,
} from "../../_components/ui";
import { finishProfile } from "../actions";

export const metadata: Metadata = { title: "What I learned" };

/**
 * Flow A step 5, "Here is what I learned": a profile from mail and calendars with a source for
 * each line, and suggested automations. Placeholder until Phase 2 builds the scan; the route and
 * the step stay so the order doesn't change.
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
  return (
    <Screen step={stepNumber(p.role, "profile")}>
      <Title>Here is what I learned</Title>
      <Lead>
        Otie will build your family&rsquo;s profile from your mail and calendars: your children,
        their schools, regular events and key contacts, each with where it came from. You fix
        anything that&rsquo;s wrong and pick the automations you want.
      </Lead>
      <Notice tone="info" className="mt-8">
        <span className="flex gap-2.5">
          <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
          <span>
            This part is coming soon. For now, carry on: Otie starts learning once you&rsquo;re set
            up.
          </span>
        </span>
      </Notice>
      <form action={finishProfile} className="flex flex-1 flex-col">
        <div className={actionsClass}>
          <button className={buttonClass.primary}>Continue</button>
        </div>
      </form>
    </Screen>
  );
}
