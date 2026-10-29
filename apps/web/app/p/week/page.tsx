import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress } from "@/lib/onboarding";
import { portalActionsEnabled } from "@/lib/portal-actions";
import { loadShell, type ShellData } from "@/lib/shell";
import { findCard, loadFamilyWeek, type WeekView } from "@/lib/week";
import { AppShell } from "../../_components/app-shell";
import { say } from "../../_components/otie";
import { PageHead } from "../../_components/page-head";
import { buttonClass, Card, EmptyState, Skeleton } from "../../_components/ui";
import { ItemDrawer } from "./_components/item-drawer";
import { LiveRefresh, RefreshButton } from "./_components/refresh";
import { WeekBoard } from "./_components/week-board";

// No names in the title or previews: chat apps show link previews (ADR-0022).
export const metadata: Metadata = {
  title: "Family Week",
  robots: { index: false, follow: false },
};

/**
 * Family Week, the first live page (MVP scope Part 6 D; ADR-0022), in the approved Otie UI and
 * the app shell. A fixed URL, signed in only: the viewer's own family's week, read through the
 * database's membership and visibility checks on every request. A forwarded link grants nothing:
 * signed out goes to sign-in (and back here), and someone in no family sees "This page is private
 * to its family." Token links (/p/<token>) are a different route and keep working without a
 * session. An item opens as a drawer on this page (`?item=<id>`), and phones pick a day
 * (`?day=<date>`): search params, never new paths (integration doc §2.1).
 */
export default function FamilyWeekPage({ searchParams }: PageProps<"/p/week">) {
  return (
    <Suspense fallback={<WeekLoading />}>
      <FamilyWeek searchParams={searchParams} />
    </Suspense>
  );
}

function WeekLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-4 w-48" />
      <Skeleton className="mt-4 h-14 w-1/2" />
      <Skeleton className="mt-12 h-14 w-full rounded-2xl" />
      <div className="mt-5 grid grid-cols-2 gap-2.5 tab:grid-cols-7">
        {Array.from({ length: 7 }, (_, n) => (
          <Skeleton key={n} className="h-96 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

const Id = z.uuid();
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function FamilyWeek({
  searchParams,
}: {
  searchParams: PageProps<"/p/week">["searchParams"];
}) {
  const userId = await currentUserId();
  if (!userId) redirect("/signin?next=week");
  await connection();
  const now = new Date();
  const [week, progress, q] = await Promise.all([
    loadFamilyWeek(db(), userId, now),
    getProgress(db(), userId),
    searchParams,
  ]);
  const shell = progress ? await loadShell(db(), progress, now) : null;
  if (!week) return <Private shell={shell} />;

  const dayParam = Day.safeParse(one(q["day"]));
  const day =
    dayParam.success && week.days.some((d) => d.date === dayParam.data) ? dayParam.data : null;
  const itemParam = one(q["item"]);
  const item = itemParam === undefined ? undefined : Id.safeParse(itemParam);
  const closeHref = day ? `/p/week?day=${day}` : "/p/week";

  const body = (
    <>
      <Head week={week} style={shell?.style ?? null} />
      <LiveRefresh active={week.refreshing} />
      <div className="otie-page otie-in">
        <WeekBoard week={week} day={day} />
      </div>
      {item ? (
        <ItemDrawer
          week={week}
          card={item.success ? findCard(week, item.data) : null}
          closeHref={closeHref}
          handovers={portalActionsEnabled()}
        />
      ) : null}
    </>
  );
  return shell ? (
    <AppShell shell={shell} current="week">
      {body}
    </AppShell>
  ) : (
    <main id="main" className="otie-main">
      {body}
    </main>
  );
}

function Head({ week, style }: { week: WeekView; style: ShellData["style"] }) {
  const first = week.days[0];
  const last = week.days.at(-1);
  const range =
    first && last
      ? `${first.weekday} ${first.dayOfMonth} to ${last.label.replace(/^\w+ /, `${last.weekday} `)}`
      : "";
  const n = week.flags.length;
  const empty = week.days.every((d) => d.cards.length === 0);
  const updated = `${week.updated[0]?.toUpperCase() ?? ""}${week.updated.slice(1)}`;
  const line = week.firstRead
    ? say(style, {
        direct: "Reading your calendar.",
        warm: "Reading your calendar now. One moment.",
        playful: "Flipping through your calendar…",
      })
    : empty
      ? say(style, {
          direct: "Empty week.",
          warm: "Nothing on the calendar this week.",
          playful: "An empty week. Rare.",
        })
      : n
        ? say(style, {
            direct: `${n} ${n === 1 ? "thing" : "things"} to sort out.`,
            warm: `Mostly sorted. ${n} ${n === 1 ? "thing still needs" : "things still need"} someone.`,
            playful: `Nearly perfect. ${n} ${n === 1 ? "gap" : "gaps"} to fill.`,
          })
        : say(style, {
            direct: "All sorted.",
            warm: "Everything has an owner this week.",
            playful: "Everyone has a job. Love it.",
          });
  return (
    <PageHead
      eyebrow={[range, week.familyName].filter(Boolean).join(" · ")}
      title="This week"
      // Ported wording (§6.1, #27): calendars and what Otie added only; no portals or chats.
      sub={
        week.firstRead
          ? "Reading your calendar for the first time. It shows here in a moment."
          : `${updated}, from every connected calendar.${week.refreshing ? " Checking for changes now." : ""}`
      }
      actions={<RefreshButton refreshing={week.refreshing} />}
      pose="peek"
      line={line}
    />
  );
}

function Private({ shell }: { shell: ShellData | null }) {
  const body = (
    <>
      <PageHead title="This page is private to its family." pose="eyes" />
      <div className="otie-page">
        <Card>
          <EmptyState
            title="Only its family can open it."
            action={
              <a className={buttonClass.small} href="/account">
                Your account
              </a>
            }
          >
            Each person signs in as themselves. A forwarded link doesn&rsquo;t open it.
          </EmptyState>
        </Card>
      </div>
    </>
  );
  return shell ? (
    <AppShell shell={shell} current="week">
      {body}
    </AppShell>
  ) : (
    <main id="main" className="otie-main">
      {body}
    </main>
  );
}
