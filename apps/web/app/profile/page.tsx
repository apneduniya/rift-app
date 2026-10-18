import type { Metadata } from "next";
import { Suspense } from "react";
import { listApprovals } from "@/lib/activity";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProfileView } from "@/lib/profile";
import { AppNav } from "../_components/app-nav";
import { Lead, Loading, Screen, Title } from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { saveLater } from "./actions";
import { ProfileReview } from "./_components/profile-review";

export const metadata: Metadata = { title: "What I learned" };

/**
 * "What I learned" after sign-up (ADR-0023): the same review as the sign-up step, for a scan that
 * finished after the person carried on (Home says "your profile is ready"), or to scan again.
 * Saving here doesn't touch sign-up.
 */
export default function ProfileLaterPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ProfileLater />
    </Suspense>
  );
}

async function ProfileLater() {
  const p = await requireMember();
  const [view, { pending }] = await Promise.all([
    getProfileView(db(), p.userId),
    listApprovals(db(), p.userId, new Date()),
  ]);
  return (
    <Screen header={<SignOut />}>
      <AppNav current="home" pending={pending.length} />
      <Title>What I learned</Title>
      <Lead>
        From your mail and calendars. Say yes to what&rsquo;s right, fix what isn&rsquo;t, then
        save.
      </Lead>
      <ProfileReview view={view} onSave={saveLater} saveLabel="Save" />
    </Screen>
  );
}
