import { Clock, MessageCircle, ShieldCheck } from "lucide-react";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, pathFor } from "@/lib/onboarding";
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
  { icon: Clock, text: "Set up in about three minutes." },
  { icon: MessageCircle, text: "Rift only messages you after you message it." },
  { icon: ShieldCheck, text: "It asks before it sends, books or changes anything." },
];

/** Signed-out home: what Rift is, and "Get started" (open sign-up, 2026-10-12). */
export default function Home() {
  return (
    <Screen wide>
      <Suspense>
        <SignedInRedirect />
      </Suspense>
      <div className="grid flex-1 grid-cols-1 content-start gap-y-8 md:grid-cols-[1fr_400px] md:content-center md:gap-x-16 md:gap-y-0">
        <div className="md:col-start-1">
          <Title>Your family&rsquo;s assistant, right in WhatsApp</Title>
          <Lead>
            Rift keeps track of school notices, bills and plans, and reminds the right person at the
            right time. It runs on your own Claude or ChatGPT plan.
          </Lead>
        </div>

        <ChatPreview
          label="Example conversation with Rift"
          subtitle="Family assistant"
          className="md:col-start-2 md:row-span-3 md:row-start-1 md:self-center"
        >
          <ChatBubble from="me" time="16:02">
            Swim moved to Thursday 4pm. Remind Arjun to pack the kit?
          </ChatBubble>
          <ChatBubble from="rift" time="16:02">
            Done. I&rsquo;ll remind Arjun on Thursday at 3pm, and I&rsquo;ve moved it on your
            calendar.
          </ChatBubble>
        </ChatPreview>

        <ul className="space-y-3 md:col-start-1 md:mt-8">
          {POINTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-3 text-[15px] text-ink">
              <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-tint text-brand"
              >
                <Icon className="size-4" strokeWidth={2} />
              </span>
              {text}
            </li>
          ))}
        </ul>

        <div className={`${actionsClass} md:col-start-1 md:max-w-[360px]`}>
          <ButtonLink href="/start">Get started</ButtonLink>
          <p className="mt-2 text-center text-[15px] text-muted md:text-left">
            Already have an account?{" "}
            <a
              href="/signin"
              className="inline-flex min-h-11 items-center font-medium text-brand underline-offset-4 hover:underline"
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
  if (progress) redirect(pathFor(progress));
  return null;
}
