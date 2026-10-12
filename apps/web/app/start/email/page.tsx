import type { Metadata } from "next";
import { Footer, Screen } from "../../_components/ui";
import { EmailForm } from "./email-form";

export const metadata: Metadata = { title: "Use email" };

/** Step 1, email route: we send a 6-digit code; typing it signs you in (or creates your account). */
export default function EmailPage() {
  return (
    <Screen step={1}>
      <EmailForm />
      <Footer />
    </Screen>
  );
}
