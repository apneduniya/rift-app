import type { Metadata } from "next";
import { Suspense } from "react";
import { planLabel } from "@/lib/box";
import { config } from "@/lib/config";
import { requireStep } from "@/lib/dal";
import { describeSignIn, simPersonName, whatsAppLink } from "@/lib/onboarding";
import { Check, MessageCircle } from "lucide-react";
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

export const metadata: Metadata = { title: "You're all set" };

/** S8 (minimal for v1): you're connected, carry on in WhatsApp. */
export default function DonePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Done />
    </Suspense>
  );
}

const TRY = [
  "Remind me to pay the school fees on Friday",
  "What's on this week?",
  "Add milk and eggs to the shopping list",
];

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
        Carry on in WhatsApp. Rift is ready to help
        {p.plans[0] ? `, using your ${planLabel(p.plans[0].provider, p.plans[0].planType)}` : ""}.
      </Lead>
      <ChatPreview label="Things to try" subtitle="Things to try" className="mt-8">
        {TRY.map((t) => (
          <ChatBubble key={t} from="me">
            {t}
          </ChatBubble>
        ))}
      </ChatPreview>
      <p className="mt-5 text-[14px] leading-relaxed text-muted">
        Want to change what Rift can see? Just ask it in chat, or come back here.
      </p>
      <p className="mt-3 text-[14px] leading-relaxed text-muted">
        {describeSignIn(p.signInMethods)}{" "}
        <a className="font-medium text-brand underline underline-offset-4" href="/account">
          Your account
        </a>
      </p>
    </Screen>
  );
}
