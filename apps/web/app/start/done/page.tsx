import type { Metadata } from "next";
import { Suspense } from "react";
import { Check, House, MessageCircle, Users } from "lucide-react";
import { config } from "@/lib/config";
import { requireStep } from "@/lib/dal";
import { describeSignIn, simPersonName, whatsAppLink } from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import {
  buttonClass,
  ChatBubble,
  ChatPreview,
  Lead,
  Loading,
  Screen,
  Title,
} from "../../_components/ui";
import { SignOut } from "../_components/signout";
import { SummaryToggle } from "./summary-toggle";

export const metadata: Metadata = { title: "You're all set" };

/**
 * Flow A step 9 (and the end of B and C): sign-up is done. The first live page (Family Week) comes
 * with Phase 2; until then this links WhatsApp and the family page, and the 6pm summary choice
 * (on by default) is saved for when summaries ship.
 */
export default function DonePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Done />
    </Suspense>
  );
}

const TRY = ["What does this week look like?", "How is Aarav doing at school?"];

async function Done() {
  const p = await requireStep("done");
  const c = config();
  const first = p.displayName?.split(" ")[0] ?? null;
  const open = whatsAppLink({
    riftNumber: c.whatsappNumber,
    simUrl: c.waSimUrl,
    simName: simPersonName(p.displayName, p.userId),
  });
  return (
    <Screen
      step={p.status === "onboarding" ? stepNumber(p.role, "done") : undefined}
      header={<SignOut />}
      actions={
        <a href={open} target="_blank" rel="noopener noreferrer" className={buttonClass.primary}>
          <MessageCircle aria-hidden className="size-5" />
          Open WhatsApp
        </a>
      }
    >
      <span
        aria-hidden
        className="mb-6 flex size-12 items-center justify-center rounded-full bg-ok-bg text-ok"
      >
        <Check className="size-6" strokeWidth={2.5} />
      </span>
      <Title>You&rsquo;re all set{first ? `, ${first}` : ""}</Title>
      <Lead>
        Carry on in WhatsApp. Your Family Week page is on its way: Otie sends the link in your chat
        as soon as it&rsquo;s ready.
      </Lead>
      <ChatPreview label="Things to ask Otie" subtitle="Things to ask" className="mt-8">
        {TRY.map((t) => (
          <ChatBubble key={t} from="me">
            {t}
          </ChatBubble>
        ))}
      </ChatPreview>
      {p.member && <SummaryToggle defaultOn={p.member.dailySummary} />}
      <a href="/home" className={`${buttonClass.secondary} mt-6`}>
        <House aria-hidden className="size-5" />
        Your Otie home
      </a>
      <a href="/family" className={`${buttonClass.secondary} mt-3`}>
        <Users aria-hidden className="size-5" />
        Family and access
      </a>
      <p className="mt-5 text-[14px] leading-relaxed text-muted">
        {describeSignIn(p.signInMethods)}{" "}
        <a className="font-medium text-ink underline underline-offset-4" href="/account">
          Your account
        </a>
      </p>
    </Screen>
  );
}
