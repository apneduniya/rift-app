import type { Metadata } from "next";
import { Suspense } from "react";
import { requireProgress } from "@/lib/dal";
import { describeSignIn } from "@/lib/onboarding";
import { buttonClass, Footer, inputClass, Lead, Loading, Screen, Title } from "../_components/ui";
import { SignOut } from "../onboarding/_components/signout";

export const metadata: Metadata = { title: "Your account" };

/**
 * Account settings (stub): how you sign in, sign out everywhere, download your data, delete your
 * account (ADR-0015 §8). Plain forms posting to same-origin route handlers.
 */
export default function AccountPage({ searchParams }: PageProps<"/account">) {
  return (
    <Suspense fallback={<Loading />}>
      <Account searchParams={searchParams} />
    </Suspense>
  );
}

async function Account({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await requireProgress();
  const error = (await searchParams)["error"];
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

      <form action="/api/account/delete" method="post" className="mt-8">
        <label htmlFor="confirm" className="block text-base font-medium">
          Delete my account
        </label>
        <p className="mt-1 text-[15px] text-muted">
          Type &ldquo;delete&rdquo; to confirm. You won&rsquo;t be able to sign in again.
        </p>
        <input
          id="confirm"
          name="confirm"
          required
          autoComplete="off"
          className={`${inputClass} mt-1.5`}
          aria-describedby="confirm-error"
        />
        <p id="confirm-error" aria-live="polite" className="mt-1.5 min-h-5 text-sm text-danger">
          {error === "confirm" ? "Type delete to confirm." : null}
        </p>
        <button className={`${buttonClass.secondary} mt-2`}>Delete my account</button>
      </form>
      <Footer />
    </Screen>
  );
}
