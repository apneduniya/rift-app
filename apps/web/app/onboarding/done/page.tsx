import type { Metadata } from "next";
import { Suspense } from "react";
import { planLabel } from "@/lib/box";
import { config } from "@/lib/config";
import { requireStep } from "@/lib/dal";
import { describeSignIn, simPersonName, whatsAppLink } from "@/lib/onboarding";
import { buttonClass, Footer, Lead, Loading, Screen, Title } from "../../_components/ui";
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
      texture="dither"
      header={<SignOut />}
      actions={
        <a href={open} target="_blank" rel="noopener noreferrer" className={buttonClass.primary}>
          Open WhatsApp
        </a>
      }
    >
      <p
        className="mb-5 flex size-12 items-center justify-center rounded-full bg-brand-green text-xl text-white"
        aria-hidden
      >
        ✓
      </p>
      <Title>You&rsquo;re all set{first ? `, ${first}` : ""}</Title>
      <Lead>
        Carry on in WhatsApp. Rift is ready to help
        {p.plans[0] ? `, using your ${planLabel(p.plans[0].provider, p.plans[0].planType)}` : ""}.
      </Lead>
      <div className="mt-8 rounded-2xl border border-line bg-white/90 p-4 backdrop-blur-sm">
        <p className="text-base font-medium">Things to try</p>
        <ul className="mt-3 space-y-2">
          {TRY.map((t) => (
            <li key={t} className="rounded-xl bg-mist px-4 py-2.5 text-[15px]">
              &ldquo;{t}&rdquo;
            </li>
          ))}
        </ul>
      </div>
      <p className="mt-5 text-[15px] text-muted">
        Want to change what Rift can see? Just ask it in chat, or come back here.
      </p>
      <p className="mt-3 text-[15px] text-muted">
        {describeSignIn(p.signInMethods)}{" "}
        <a className="font-medium text-brand underline underline-offset-4" href="/account">
          Your account
        </a>
      </p>
      <Footer />
    </Screen>
  );
}
