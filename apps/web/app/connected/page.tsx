import { Check, MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { connectableApp } from "@/lib/apps";
import { config } from "@/lib/config";
import { whatsAppLink } from "@/lib/onboarding";
import { buttonClass, Card, Lead, Loading, Screen, Title } from "../_components/ui";

export const metadata: Metadata = { title: "Connect an app", robots: { index: false } };

/**
 * Where a chat connect link lands: the result, and the way back to WhatsApp. A gate card in the
 * approved UI (integration doc §7); no app shell, because the link works without a session.
 */
export default function ConnectedPage({ searchParams }: PageProps<"/connected">) {
  return (
    <Suspense fallback={<Loading />}>
      <Connected searchParams={searchParams} />
    </Suspense>
  );
}

const COPY = {
  ok: (app: string) => ({
    title: `${app} is connected`,
    lead: "You can close this page. Otie has messaged you on WhatsApp.",
  }),
  cancelled: (app: string) => ({
    title: `${app} wasn't connected`,
    lead: "Nothing changed. Ask Otie for a new link whenever you're ready.",
  }),
  permissions: (app: string) => ({
    title: `${app} needs one more permission`,
    lead: "It connected without the access Otie needs. Ask Otie for a new link, and leave every box ticked on the sign-in screen.",
  }),
  expired: () => ({
    title: "This link has expired",
    lead: "Links work for 30 minutes. Ask Otie on WhatsApp to send a new one.",
  }),
  // OT-011: signed in to the portal as someone other than the person the link was made for.
  "not-yours": () => ({
    title: "This link is for someone else",
    lead: "It was made for another person’s Otie, so nothing was connected. Ask Otie on WhatsApp for your own link.",
  }),
  unavailable: () => ({
    title: "We couldn't connect right now",
    lead: "Please try again in a few minutes by asking Otie for a new link.",
  }),
} as const;

async function Connected({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const state = typeof sp["state"] === "string" && sp["state"] in COPY ? sp["state"] : "expired";
  const app =
    connectableApp(typeof sp["app"] === "string" ? sp["app"] : null, { fromChat: true })?.name ??
    "The app";
  const copy = COPY[state as keyof typeof COPY](app);
  const c = config();
  const back = whatsAppLink({ riftNumber: c.whatsappNumber, simUrl: c.waSimUrl });
  return (
    <Screen
      actions={
        <a href={back} className={buttonClass.primary}>
          <MessageCircle aria-hidden className="size-5" />
          Back to WhatsApp
        </a>
      }
    >
      <Card className="otie-in">
        {state === "ok" && (
          <span
            aria-hidden
            className="mb-6 flex size-12 items-center justify-center rounded-full bg-ok-bg text-ok"
          >
            <Check className="size-6" strokeWidth={2.5} />
          </span>
        )}
        <Title>{copy.title}</Title>
        <Lead>{copy.lead}</Lead>
      </Card>
    </Screen>
  );
}
