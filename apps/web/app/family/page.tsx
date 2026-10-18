import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireProgress } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { pathFor } from "@/lib/onboarding";
import { schoolSettings } from "@/lib/school";
import { Eyebrow, Lead, Loading, Notice, Screen, Title } from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { FamilyView } from "./_components/family-view";
import { SchoolLinks } from "./_components/school-links";

export const metadata: Metadata = { title: "Family and access" };

/**
 * Family and access (MVP scope Part 6 C; reuses the demo's family screen): members with role and
 * colour; the admin and co-admin invite, resend, revoke and remove, and add or edit child
 * profiles. Children see who is in the family. Who can open each page comes with the live pages
 * (Phase 2). Leaving a family is not offered yet.
 */
export default function FamilyPage() {
  return (
    <Suspense fallback={<Loading />}>
      <FamilyAndAccess />
    </Suspense>
  );
}

async function FamilyAndAccess() {
  const p = await requireProgress();
  if (p.status === "onboarding" && p.step !== "family") redirect(pathFor(p));
  const family = await getFamily(db(), p.userId);
  const school = await schoolSettings(db(), p.userId, new Date());
  return (
    <Screen header={<SignOut />}>
      <Eyebrow>{family?.name ?? "Your family"}</Eyebrow>
      <Title>Family and access</Title>
      <Lead>
        One family. Each of you has your own chat with Otie. Shared pages keep everyone together.
      </Lead>
      {family ? (
        <FamilyView family={family} />
      ) : (
        <Notice className="mt-8">You&rsquo;re not in a family yet.</Notice>
      )}
      {school && school.length > 0 && p.status !== "onboarding" && <SchoolLinks kids={school} />}
      <Notice tone="info" className="mt-8">
        <span className="flex gap-2.5">
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            Your own chat with Otie is private: nobody else in the family can open it. Your accounts
            stay yours.
          </span>
        </span>
      </Notice>
      <p className="mt-6 text-[14px] text-muted">
        <a className="font-medium text-ink underline underline-offset-4" href="/account">
          Your account
        </a>
      </p>
    </Screen>
  );
}
