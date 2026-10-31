import type { Metadata } from "next";
import { Suspense } from "react";
import { requireProgress } from "@/lib/dal";
import { db } from "@/lib/db";
import { describeSignIn } from "@/lib/onboarding";
import { loadShell } from "@/lib/shell";
import { AppShell } from "../_components/app-shell";
import { SetRow } from "../_components/controls";
import { PageHead } from "../_components/page-head";
import { buttonClass, Card, Loading } from "../_components/ui";
import { NameForm } from "./name-form";

export const metadata: Metadata = { title: "Your account" };

/**
 * Your account: your name, how you sign in, sign out everywhere, download your data (ADR-0015 §8), in the
 * approved UI's settings-panel style (integration doc §7). Plain forms posting to same-origin
 * route handlers. No "Delete my account" until the purge job exists (Adarsh, 2026-10-12; C11).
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
  const shell = await loadShell(db(), p, new Date());
  return (
    <AppShell shell={shell} current="settings">
      <PageHead
        eyebrow="Settings"
        title="Your account"
        sub={describeSignIn(p.signInMethods) ?? "You sign in with Google or an emailed code."}
        pose="think"
      />
      <div className="otie-page">
        <Card id="account" title="Account" className="otie-in max-w-[640px]">
          <NameForm name={p.displayName} />
          <SetRow title="Sign out everywhere" sub="Every browser where you're signed in to Otie.">
            <form action="/api/auth/signout" method="post">
              <input type="hidden" name="scope" value="everywhere" />
              <button className={buttonClass.small}>Sign out everywhere</button>
            </form>
          </SetRow>
          <SetRow
            title="Download my data"
            sub="Your account, family, plans and connections, as a file."
          >
            <form action="/api/account/export" method="post">
              <button className={buttonClass.small}>Download my data</button>
            </form>
          </SetRow>
        </Card>
      </div>
    </AppShell>
  );
}
