import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { returnPage } from "@/lib/names";
import { loadSchoolPage } from "@/lib/school";
import { Lead, Loading, Screen, Title } from "../../../_components/ui";
import { SchoolBoard } from "./_components/school-board";

// No names in the title or previews: chat apps show link previews (ADR-0022).
export const metadata: Metadata = {
  title: "School",
  robots: { index: false, follow: false },
};

/**
 * A child's School page (MVP scope Part 6 D, Flow E5; ADR-0024 on ADR-0022's engine). A fixed,
 * signed-in URL: parents open every child's page, a child only their own, and the database checks
 * it on every read. A forwarded link grants nothing: signed out goes to sign-in (and back here);
 * anyone else sees "This page is private to its family."
 */
export default function SchoolPage({ params }: { params: Promise<{ child: string }> }) {
  return (
    <Suspense fallback={<Loading />}>
      <School params={params} />
    </Suspense>
  );
}

async function School({ params }: { params: Promise<{ child: string }> }) {
  const { child } = await params;
  const key = child.toLowerCase();
  const userId = await currentUserId();
  if (!userId) {
    const next = returnPage(`school-${key}`);
    redirect(next ? `/signin?next=${next}` : "/signin");
  }
  await connection();
  const page = await loadSchoolPage(db(), userId, key, new Date());
  if (page.kind === "private") return <Private />;
  return (
    <Screen wide>
      <SchoolBoard view={page.view} />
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
