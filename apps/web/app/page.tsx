import { MessageCircle, ShieldCheck, Users } from "lucide-react";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, landingPath } from "@/lib/onboarding";
import { FilmHead, StartFrame } from "./_components/onboarding";
import { actionsClass, ButtonLink, ChatBubble, ChatPreview } from "./_components/ui";

const POINTS = [
  { icon: Users, text: "One chat for each of you, on one Otie number." },
  { icon: MessageCircle, text: "Otie only messages you after you message it." },
  {
    icon: ShieldCheck,
    text: "It asks before it sends mail outside the family, invites people or books.",
  },
];

/**
 * Signed-out home in the film's sign-in look (integration doc §7): what Otie is, an example
 * chat where the profile card sits, and the way in (Flow A step 1 is /start).
 */
export default function Home() {
  return (
    <StartFrame
      pose="wave"
      line="Hi, I'm Otie."
      card={
        <ChatPreview
          label="Example conversation with Otie"
          subtitle="Family assistant"
          className="otie-in desk:max-w-[400px]"
        >
          <ChatBubble from="me" time="16:02">
            What does this week look like?
          </ChatBubble>
          <ChatBubble from="otie" time="16:02">
            4 school items and 1 clash. Thu 4pm: your Teams call overlaps Ethan&rsquo;s swim pickup.
            Arjun is free. Ask him to take it?
          </ChatBubble>
        </ChatPreview>
      }
    >
      <Suspense>
        <SignedInRedirect />
      </Suspense>
      <FilmHead
        title="Your family's week, school and trips, in one chat"
        sub="Otie keeps track of who does what this week, how each child is doing at school, and the next family trip. It runs on your own Claude or ChatGPT plan."
      />
      <ul className="otie-in mt-8 space-y-3">
        {POINTS.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-center gap-3 text-[15px] text-ink">
            <span
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white text-ink shadow-card"
            >
              <Icon className="size-4" strokeWidth={2} />
            </span>
            {text}
          </li>
        ))}
      </ul>
      <div className={actionsClass}>
        <ButtonLink href="/start">Start your family space</ButtonLink>
        <p className="mt-2 text-center text-[15px] text-muted">
          Already have an account?{" "}
          <a
            href="/signin"
            className="inline-flex min-h-11 items-center font-medium text-ink underline underline-offset-4"
          >
            Sign in
          </a>
        </p>
      </div>
    </StartFrame>
  );
}

async function SignedInRedirect() {
  const userId = await currentUserId();
  if (!userId) return null;
  const progress = await getProgress(db(), userId);
  if (progress) redirect(landingPath(progress));
  return null;
}
