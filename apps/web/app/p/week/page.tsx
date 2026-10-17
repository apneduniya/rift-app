import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { loadFamilyWeek } from "@/lib/week";
import { Eyebrow, Lead, Loading, Notice, Screen, Title } from "../../_components/ui";
import { WeekBoard } from "./_components/week-board";

// No names in the title or previews: chat apps show link previews (ADR-0022).
export const metadata: Metadata = {
  title: "Family Week",
  robots: { index: false, follow: false },
};

/**
 * Family Week, the first live page (MVP scope Part 6 D; ADR-0022). A fixed URL, signed in only:
 * the viewer's own family's week, read through the database's membership and visibility checks
 * on every request. A forwarded link grants nothing: signed out goes to sign-in (and back here),
 * and someone in no family sees "This page is private to its family." Token links (/p/<token>)
 * are a different route and keep working without a session.
 */
export default function FamilyWeekPage({ searchParams }: PageProps<"/p/week">) {
  return (
    <Suspense fallback={<Loading />}>
      <FamilyWeek searchParams={searchParams} />
    </Suspense>
  );
}

async function FamilyWeek({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const userId = await currentUserId();
  if (!userId) redirect("/signin?next=week");
  await connection();
  const week = await loadFamilyWeek(db(), userId, new Date());
  if (!week) return <Private />;
  const error = (await searchParams)["error"] === "owner";
  return (
    <Screen wide>
      <Eyebrow>{week.familyName ?? "Your family"} · Family Week</Eyebrow>
      <Title>Who does what this week</Title>
      {error && (
        <Notice className="mt-6" role="alert">
          That didn&rsquo;t change. Only a parent or the item&rsquo;s owner can give it to someone
          else.
        </Notice>
      )}
      <WeekBoard week={week} />
    </Screen>
  );
}

function Private() {
  return (
    <Screen>
      <span
        aria-hidden
        className="mb-6 flex size-12 items-center justify-center rounded-full bg-subtle"
      >
        <Lock className="size-5 text-muted" />
      </span>
      <Title>This page is private to its family.</Title>
      <Lead>Only the family it belongs to can open it, each person signed in as themselves.</Lead>
      <p className="mt-6 text-[15px] text-muted">
        <a className="font-medium text-ink underline underline-offset-4" href="/account">
          Your account
        </a>
      </p>
    </Screen>
  );
}
