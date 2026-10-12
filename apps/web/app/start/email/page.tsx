import type { Metadata } from "next";
import { Suspense } from "react";
import { getPendingGoogle } from "@/lib/dal";
import { Footer, Loading, Screen } from "../../_components/ui";
import { EmailForm } from "./email-form";

export const metadata: Metadata = { title: "Use email" };

/** Step 1, email route: we send a 6-digit code; typing it signs you in (or creates your account). */
export default function EmailPage() {
  return (
    <Screen step={1}>
      <Suspense fallback={<Loading />}>
        <Email />
      </Suspense>
      <Footer />
    </Screen>
  );
}

/** After a Google sign-in whose address Google doesn't vouch for: confirm it with a code first. */
async function Email() {
  const google = await getPendingGoogle();
  return <EmailForm confirmEmail={google?.email ?? null} />;
}
