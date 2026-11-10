import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { linkOwner, readConnectLink, someoneElse } from "@/lib/chat-connect";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { buttonClass, Card, Lead, Loading, Screen, Title } from "../../../_components/ui";
import { continueConnect } from "../../actions";

export const metadata: Metadata = { title: "Connect an app", robots: { index: false } };

/**
 * The step before Composio's sign-in for a chat connect link (OT-011): whose Otie this connects
 * to (first name and the last two digits of their WhatsApp number, nothing more), and Continue.
 * Works without a portal session; someone signed in as another person is turned away.
 */
export default function ConfirmPage(props: PageProps<"/c/[token]/confirm">) {
  return (
    <Suspense fallback={<Loading />}>
      <Confirm {...props} />
    </Suspense>
  );
}

async function Confirm({ params }: PageProps<"/c/[token]/confirm">) {
  const { token } = await params;
  const link = readConnectLink(token);
  if (!link.ok) redirect(`/connected?state=${link.reason}`);
  if (someoneElse(link.claims, await currentUserId())) redirect("/connected?state=not-yours");
  const { firstName, lastDigits } = await linkOwner(db(), link.claims.userId);
  const whose = firstName ? `${firstName}’s Otie` : "an Otie account";
  return (
    <Screen
      actions={
        <form action={continueConnect.bind(null, token)}>
          <button type="submit" className={buttonClass.primary}>
            Continue
          </button>
        </form>
      }
    >
      <Card className="otie-in">
        <Title>Connect {link.app.name}</Title>
        <Lead>
          This connects your {link.app.name} to {whose}
          {lastDigits ? `, on the WhatsApp number ending ${lastDigits}` : ""}.
        </Lead>
        <p className="mt-4 text-[15px] leading-relaxed text-muted">
          Only continue if that&rsquo;s you. If someone sent you this link, close this page.
        </p>
      </Card>
    </Screen>
  );
}
