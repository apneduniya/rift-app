import type { Metadata } from "next";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { stepNumber } from "@/lib/steps";
import { TimeZoneSync } from "../_components/time-zone-sync";
import { Lead, Loading, Screen, Title } from "../../_components/ui";
import { WhatsAppLink } from "./whatsapp-link";

export const metadata: Metadata = { title: "Send Otie one message" };

/**
 * Flow A step 2 (and B/C): the reverse OTP (ADR-0015 §1–2). The person sends Otie a prefilled
 * code from their own phone; that inbound message proves the number. Otie never messages first.
 */
export default function WhatsAppPage() {
  return (
    <Suspense fallback={<Loading />}>
      <WhatsApp />
    </Suspense>
  );
}

async function WhatsApp() {
  const p = await requireStep("whatsapp");
  return (
    <Screen step={stepNumber(p.role, "whatsapp")} wide>
      <WhatsAppLink>
        <TimeZoneSync />
        <Title>Send Otie one message</Title>
        <Lead>WhatsApp opens with the message ready. Tap send. This proves your number.</Lead>
      </WhatsAppLink>
    </Screen>
  );
}
