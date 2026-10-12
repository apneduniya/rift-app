import type { Metadata } from "next";
import { Suspense } from "react";
import { requireProgress } from "@/lib/dal";
import { describeSignIn } from "@/lib/onboarding";
import { buttonClass, Lead, Loading, Screen, Title } from "../_components/ui";
import { SignOut } from "../onboarding/_components/signout";

export const metadata: Metadata = { title: "Your account" };

/**
 * Account settings (stub): how you sign in, sign out everywhere, download your data (ADR-0015 §8).
 * Plain forms posting to same-origin route handlers. No "Delete my account" until the purge job
 * exists (Adarsh, 2026-10-12).
 */
export default function AccountPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Account />
    </Suspense>
  );
}

async function Account() {
  const p = await requireProgress();
  return (
    <Screen header={<SignOut />}>
      <Title>Your account</Title>
      <Lead>
        {describeSignIn(p.signInMethods) ?? "You sign in with Google or an emailed code."}
      </Lead>

      <form action="/api/auth/signout" method="post" className="mt-8">
        <input type="hidden" name="scope" value="everywhere" />
        <button className={buttonClass.secondary}>Sign out everywhere</button>
      </form>

      <form action="/api/account/export" method="post" className="mt-3">
        <button className={buttonClass.secondary}>Download my data</button>
      </form>
    </Screen>
  );
}
