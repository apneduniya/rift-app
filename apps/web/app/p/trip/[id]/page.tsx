import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { returnPage } from "@/lib/names";
import { getProgress } from "@/lib/onboarding";
import { loadShell } from "@/lib/shell";
import { currentStep } from "@/lib/steps";
import { loadTripPage } from "@/lib/trip";
import { AppShell } from "../../../_components/app-shell";
import type { ShellKey } from "../../../_components/nav";
import { PageHead } from "../../../_components/page-head";
import { Lead, Screen, Skeleton, Title } from "../../../_components/ui";
import { TripItemDrawer } from "./_components/item-drawer";
import { TripBoard, tripHead } from "./_components/trip-board";

// No names or places in the title or previews: chat apps show link previews (ADR-0022).
export const metadata: Metadata = {
  title: "Trip",
  robots: { index: false, follow: false },
};

/**
 * A trip's page (MVP scope Part 6 D, flow E3; ADR-0029 on ADR-0022's engine), in the approved
 * Otie UI and the app shell. A fixed, signed-in URL (`/p/trip/<uuid>`): everyone in the trip's
 * family can open it and the database checks it on every read. A forwarded link grants nothing:
 * signed out goes to sign-in (and back here); anyone else, or a made-up id, sees "This page is
 * private to its family." An item opens as a drawer (`?item=<id>`), a search param.
 */
export default function TripPage({ params, searchParams }: PageProps<"/p/trip/[id]">) {
  return (
    <Suspense fallback={<TripLoading />}>
      <Trip params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function TripLoading() {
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

/**
 * The nav has no Trip entry yet (S3 is another package's); a key that matches no entry, so
 * nothing is highlighted. Replace with `trip:<id>` once `ShellKey` has it.
 */
const NO_NAV_ENTRY = "trip" as ShellKey;
const Id = z.uuid();
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Trip({
  params,
  searchParams,
}: {
  params: PageProps<"/p/trip/[id]">["params"];
  searchParams: PageProps<"/p/trip/[id]">["searchParams"];
}) {
  const { id: raw } = await params;
  const id = raw.toLowerCase();
  const userId = await currentUserId();
  if (!userId) {
    const next = returnPage(`trip-${id}`);
    redirect(next ? `/signin?next=${next}` : "/signin");
  }
  await connection();
  const now = new Date();
  const [page, progress, q] = await Promise.all([
    loadTripPage(db(), userId, id, now),
    getProgress(db(), userId),
    searchParams,
  ]);
  // The shell only for someone who finished sign-up; the page's own check is `loadTripPage`.
  const member =
    progress && progress.status !== "deleted" && currentStep(progress) === "done" ? progress : null;
  const shell = member ? await loadShell(db(), member, now) : null;

  if (page.kind === "private") {
    if (!shell) return <PrivateScreen />;
    return (
      <AppShell shell={shell} current={NO_NAV_ENTRY}>
        <PageHead
          title="This page is private to its family."
          sub="Only the family it belongs to can open it, each person signed in as themselves."
          pose="peek"
        />
      </AppShell>
    );
  }
  const view = page.view;
  const head = tripHead(view, shell?.style ?? null);
  const itemParam = one(q["item"]);
  const item = itemParam === undefined ? undefined : Id.safeParse(itemParam);
  const base = `/p/trip/${view.id}`;
  const cards = [...view.bookings, ...view.days.flatMap((d) => d.items), ...view.undated];
  const body = (
    <>
      <TripBoard view={view} />
      {item ? (
        <TripItemDrawer
          view={view}
          card={item.success ? (cards.find((c) => c.id === item.data) ?? null) : null}
          closeHref={base}
        />
      ) : null}
    </>
  );
  if (!shell)
    return (
      <Screen wide>
        <Title>{view.title}</Title>
        <Lead>{head.sub}</Lead>
        <div className="mt-6">{head.actions}</div>
        {body}
      </Screen>
    );
  return (
    <AppShell shell={shell} current={NO_NAV_ENTRY}>
      <PageHead
        eyebrow={head.eyebrow}
        title={view.title}
        sub={head.sub}
        actions={head.actions}
        pose={view.allBooked ? "celebrate" : "wave"}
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
