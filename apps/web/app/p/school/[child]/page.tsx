import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { returnPage } from "@/lib/names";
import { getProgress } from "@/lib/onboarding";
import { loadSchoolPage } from "@/lib/school";
import { loadShell } from "@/lib/shell";
import { currentStep } from "@/lib/steps";
import { AppShell } from "../../../_components/app-shell";
import { PageHead } from "../../../_components/page-head";
import { Lead, Screen, Skeleton, Title } from "../../../_components/ui";
import { SchoolBoard, schoolHead } from "./_components/school-board";

// No names in the title or previews: chat apps show link previews (ADR-0022).
export const metadata: Metadata = {
  title: "School",
  robots: { index: false, follow: false },
};

/**
 * A child's School page (MVP scope Part 6 D, Flow E5; ADR-0024 on ADR-0022's engine), in the
 * approved Otie UI and the app shell (WP6). A fixed, signed-in URL: parents open every child's
 * page, a child only their own, and the database checks it on every read. A forwarded link grants
 * nothing: signed out goes to sign-in (and back here); anyone else sees "This page is private to
 * its family." The filter (`?show=`) is a search param, so it works without JavaScript.
 */
export default function SchoolPage({ params, searchParams }: PageProps<"/p/school/[child]">) {
  return (
    <Suspense fallback={<SchoolLoading />}>
      <School params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function SchoolLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-4 w-40" />
      <Skeleton className="mt-4 h-14 w-2/3" />
      <div className="mt-12 grid gap-6 md:grid-cols-[3fr_2fr]">
        <Skeleton className="h-72 w-full rounded-card" />
        <Skeleton className="h-48 w-full rounded-card" />
      </div>
    </div>
  );
}

async function School({
  params,
  searchParams,
}: {
  params: PageProps<"/p/school/[child]">["params"];
  searchParams: PageProps<"/p/school/[child]">["searchParams"];
}) {
  const { child } = await params;
  const q = await searchParams;
  const key = child.toLowerCase();
  const userId = await currentUserId();
  if (!userId) {
    const next = returnPage(`school-${key}`);
    redirect(next ? `/signin?next=${next}` : "/signin");
  }
  await connection();
  const now = new Date();
  const [page, progress] = await Promise.all([
    loadSchoolPage(db(), userId, key, now),
    getProgress(db(), userId),
  ]);
  // The shell only for someone who finished sign-up; the page's own check is `loadSchoolPage`.
  const member =
    progress && progress.status !== "deleted" && currentStep(progress) === "done" ? progress : null;
  const shell = member ? await loadShell(db(), member, now) : null;

  if (page.kind === "private") {
    if (!shell) return <PrivateScreen />;
    return (
      <AppShell shell={shell} current={`school:${key}`}>
        <PageHead
          title="This page is private to its family."
          sub="Only the family it belongs to can open it, each person signed in as themselves."
          pose="peek"
        />
      </AppShell>
    );
  }
  const show = typeof q["show"] === "string" ? q["show"] : "all";
  const head = schoolHead(page.view, shell?.style ?? null);
  const body = <SchoolBoard view={page.view} show={show} />;
  if (!shell)
    return (
      <Screen wide>
        <Title>{head.title}</Title>
        <Lead>{head.sub}</Lead>
        <div className="mt-6">{head.actions}</div>
        {body}
      </Screen>
    );
  return (
    <AppShell shell={shell} current={`school:${page.view.child.key}`}>
      <PageHead
        eyebrow={head.eyebrow}
        title={head.title}
        sub={head.sub}
        actions={head.actions}
        pose="school"
        line={head.line}
      />
      {body}
    </AppShell>
  );
}

function PrivateScreen() {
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
