import type { Metadata } from "next";
import { requireStep } from "@/lib/dal";
import { stepNumber } from "@/lib/steps";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { SignUpCard } from "../_components/start-card";
import { WhatsAppLink } from "./whatsapp-link";

export const metadata: Metadata = { title: "Send Otie one message" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow A step 2 (and B/C): the reverse OTP (ADR-0015 §1–2). The person sends Otie a prefilled
 * code from their own phone; that inbound message proves the number. Otie never messages first.
 * Not drawn in the prototype (integration doc §7): the film's layout, Otie holding a phone.
 */
export default function WhatsAppPage() {
  return <WhatsApp />;
}

async function WhatsApp() {
  const p = await requireStep("whatsapp");
  return (
    <StartFrame
      step={stepNumber(p.role, "whatsapp")}
      exit
      pose="phone"
      line="Say hi from your phone, and we're linked."
      card={<SignUpCard p={p} />}
    >
      <WhatsAppLink>
        <FilmHead
          title="Send Otie one message"
          sub="WhatsApp opens with the message ready. Tap send. This proves your number."
        />
      </WhatsAppLink>
    </StartFrame>
  );
}
