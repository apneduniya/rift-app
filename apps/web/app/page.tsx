import { MessageCircle, ShieldCheck, Users } from "lucide-react";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, landingPath } from "@/lib/onboarding";
import {
  actionsClass,
  ButtonLink,
  ChatBubble,
  ChatPreview,
  Lead,
  Screen,
  Title,
} from "./_components/ui";

const POINTS = [
  { icon: Users, text: "One chat for each of you, on one Otie number." },
  { icon: MessageCircle, text: "Otie only messages you after you message it." },
  { icon: ShieldCheck, text: "It asks before it sends, books or pays." },
];

/** Signed-out home: what Otie is, and the way in (Flow A step 1 is /start). */
export default function Home() {
  return (
    <Screen wide>
      <Suspense>
        <SignedInRedirect />
      </Suspense>
      <div className="grid flex-1 grid-cols-1 content-start gap-y-8 md:grid-cols-[1fr_400px] md:content-center md:gap-x-16 md:gap-y-0">
        <div className="md:col-start-1">
          <Title>Your family&rsquo;s week, school and trips, in one chat</Title>
          <Lead>
            Otie keeps track of who does what this week, how each child is doing at school, and the
            next family trip. It runs on your own Claude or ChatGPT plan.
          </Lead>
        </div>

        <ChatPreview
          label="Example conversation with Otie"
          subtitle="Family assistant"
          className="md:col-start-2 md:row-span-3 md:row-start-1 md:self-center"
        >
          <ChatBubble from="me" time="16:02">
            What does this week look like?
          </ChatBubble>
          <ChatBubble from="otie" time="16:02">
            4 school items and 1 clash. Thu 4pm: your Teams call overlaps Ethan&rsquo;s swim pickup.
            Arjun is free. Ask him to take it?
          </ChatBubble>
        </ChatPreview>

        <ul className="space-y-3 md:col-start-1 md:mt-8">
          {POINTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-3 text-[15px] text-ink">
              <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-tint text-ink"
              >
                <Icon className="size-4" strokeWidth={2} />
              </span>
              {text}
            </li>
          ))}
        </ul>

        <div className={`${actionsClass} md:col-start-1 md:max-w-[360px]`}>
          <ButtonLink href="/start">Start your family space</ButtonLink>
          <p className="mt-2 text-center text-[15px] text-muted md:text-left">
            Already have an account?{" "}
            <a
              href="/signin"
              className="inline-flex min-h-11 items-center font-medium text-ink underline underline-offset-4"
            >
              Sign in
            </a>
          </p>
        </div>
      </div>
    </Screen>
  );
}

async function SignedInRedirect() {
  const userId = await currentUserId();
  if (!userId) return null;
  const progress = await getProgress(db(), userId);
  if (progress) redirect(landingPath(progress));
  return null;
}
