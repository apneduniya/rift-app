import type { Metadata } from "next";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProfileView } from "@/lib/profile";
import { loadShell } from "@/lib/shell";
import { AppShell } from "../_components/app-shell";
import { PageHead } from "../_components/page-head";
import { saveLater } from "./actions";
import { ProfileReview } from "./_components/profile-review";

export const metadata: Metadata = { title: "What I learned" };

/**
 * No page-wide skeleton: it reads the session, so it blocks on the server and a tap keeps the
 * current page (and the tab bar) up until this one is ready. The skeleton showed for React's
 * ~300 ms minimum, without the header or tab bar, and then the page jumped in under it.
 */
export const instant = false;

/**
 * "What I learned" after sign-up (ADR-0023): the same review as the sign-up step, for a scan that
 * finished after the person carried on (Home says "your profile is ready"), or to scan again.
 * Saving here doesn't touch sign-up. On the app shell, in the portal's card style (§7).
 */
export default function ProfileLaterPage() {
  return <ProfileLater />;
}

async function ProfileLater() {
  const p = await requireMember();
  const [view, shell] = await Promise.all([
    getProfileView(db(), p.userId),
    loadShell(db(), p, new Date()),
  ]);
  return (
    <AppShell shell={shell} current="home">
      <PageHead
        eyebrow="Home"
        title="What I learned"
        sub="From your mail and calendars. Say yes to what's right, fix what isn't, then save."
        pose="mail"
        line="Only you see this until you say yes."
      />
      <div className="otie-page">
        <div className="flex max-w-[640px] flex-col pb-6">
          <ProfileReview view={view} onSave={saveLater} saveLabel="Save" />
        </div>
      </div>
    </AppShell>
  );
}
