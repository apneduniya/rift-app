import type { Metadata } from "next";
import { TimeZoneSync } from "../_components/time-zone-sync";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { Eyebrow, Lead, Loading, Screen, Title } from "../../_components/ui";
import { WhatsAppLink } from "./whatsapp-link";

export const metadata: Metadata = { title: "Say hi on WhatsApp" };

/**
 * S4: the reverse OTP (ADR-0015 §1–2). The person sends Rift a prefilled code from their own
 * phone; that inbound message proves the number. Rift never messages them first.
 */
export default function WhatsAppPage() {
  return (
    <Suspense fallback={<Loading />}>
      <WhatsApp />
    </Suspense>
  );
}

async function WhatsApp() {
  await requireStep("whatsapp");
  return (
    <Screen step={4} wide>
      <WhatsAppLink>
        <Eyebrow>Last step</Eyebrow>
        <TimeZoneSync />
        <Title>Say hi to Rift on WhatsApp</Title>
        <Lead>
          We&rsquo;ve written the message for you. Just press send. That&rsquo;s how Rift knows this
          number is yours.
        </Lead>
      </WhatsAppLink>
    </Screen>
  );
}
