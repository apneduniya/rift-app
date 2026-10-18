import { Bell, CalendarDays, ChevronRight, Repeat } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import {
  type ActionView,
  listApprovals,
  recentActions,
  todayItems,
  userTimeZone,
} from "@/lib/activity";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { portalActionsEnabled } from "@/lib/portal-actions";
import { profileReady } from "@/lib/profile";
import { formatWhen } from "@/lib/when";
import { AppNav } from "../_components/app-nav";
import { Eyebrow, Group, Loading, Notice, Screen, StatusChip, Title } from "../_components/ui";
import { UndoButton } from "../approvals/answer-buttons";
import { SignOut } from "../start/_components/signout";

export const metadata: Metadata = { title: "Home" };

/**
 * Home (MVP scope Part 6 C; reuses the demo's home: "Coming up today", the living pages, "Quietly
 * taken care of"): today for this person, what waits for their yes, their live pages, and what
 * Otie did recently, each with Undo for 24 hours where an undo exists (an event Otie added to or
 * moved on their own calendar). Sent mail has no undo: it shows as sent.
 */
export default function HomePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Home />
    </Suspense>
  );
}

const PAGES = [
  { href: "/p/week", title: "Family Week", line: "Who does what this week, in everyone's colour." },
];

function greeting(now: Date, timeZone: string): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now),
  );
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

async function Home() {
  const p = await requireMember();
  const now = new Date();
  const timeZone = await userTimeZone(db(), p.userId);
  const [today, { pending }, actions, profile] = await Promise.all([
    todayItems(db(), p.userId, timeZone, now),
    listApprovals(db(), p.userId, now),
    recentActions(db(), p.userId, now),
    profileReady(db(), p.userId),
  ]);
  const first = p.displayName?.split(" ")[0];
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);
  const canUndo = portalActionsEnabled();

  return (
    <Screen header={<SignOut />}>
      <AppNav current="home" pending={pending.length} />
      <Eyebrow>{date}</Eyebrow>
      <Title>
        {greeting(now, timeZone)}
        {first ? `, ${first}` : ""}
      </Title>

      {profile && (
        <Link
          href="/profile"
          className="mt-6 flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4 hover:bg-subtle"
        >
          <span>
            <span className="block text-base font-medium">Your profile is ready</span>
            <span className="block text-[14px] text-muted">
              See what Otie learned from your mail, and say yes to what&rsquo;s right.
            </span>
          </span>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
        </Link>
      )}

      <section aria-labelledby="today" className="mt-8">
        <h2 id="today" className="text-[17px] font-semibold">
          Coming up today
        </h2>
        {today.length === 0 ? (
          <p className="mt-2 text-[15px] leading-relaxed text-muted">
            No reminders or updates due today. Your calendars are on{" "}
            <Link href="/p/week" className="font-medium text-ink underline underline-offset-4">
              Family Week
            </Link>
            .
          </p>
        ) : (
          <Group as="ul" className="mt-3">
            {today.map((t) => (
              <li
                key={`${t.kind}:${t.at.toISOString()}:${t.text}`}
                className="flex items-center gap-3 p-4"
              >
                <span className="w-[72px] shrink-0 text-[14px] text-muted tabular-nums">
                  {formatWhen(t.at, timeZone, now)}
                </span>
                {t.kind === "reminder" ? (
                  <Bell aria-hidden className="size-4 shrink-0 text-accent" />
                ) : (
                  <Repeat aria-hidden className="size-4 shrink-0 text-accent" />
                )}
                <span className="min-w-0 flex-1 text-[15px]">{t.text}</span>
              </li>
            ))}
          </Group>
        )}
      </section>

      <section aria-labelledby="waiting" className="mt-8">
        <h2 id="waiting" className="text-[17px] font-semibold">
          Waiting for your yes
        </h2>
        {pending.length === 0 ? (
          <p className="mt-2 text-[15px] text-muted">Nothing right now.</p>
        ) : (
          <Group as="ul" className="mt-3">
            {pending.slice(0, 3).map((a) => (
              <li key={a.id}>
                <Link
                  href="/approvals"
                  className="flex min-h-14 items-center gap-3 p-4 hover:bg-subtle"
                >
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
                    {a.card.split("\n")[0]?.replace(/\?$/, "")}
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
                </Link>
              </li>
            ))}
            {pending.length > 3 && (
              <li>
                <Link
                  href="/approvals"
                  className="flex min-h-12 items-center p-4 text-[15px] text-muted"
                >
                  {pending.length - 3} more
                </Link>
              </li>
            )}
          </Group>
        )}
      </section>

      <section aria-labelledby="pages" className="mt-8">
        <h2 id="pages" className="text-[17px] font-semibold">
          Your live pages
        </h2>
        <Group as="ul" className="mt-3">
          {PAGES.map((page) => (
            <li key={page.href}>
              <Link
                href={page.href}
                className="flex min-h-14 items-center gap-3 p-4 hover:bg-subtle"
              >
                <CalendarDays aria-hidden className="size-5 shrink-0 text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium">{page.title}</span>
                  <span className="block text-[14px] text-muted">{page.line}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
              </Link>
            </li>
          ))}
        </Group>
      </section>

      <section aria-labelledby="done" className="mt-8">
        <h2 id="done" className="text-[17px] font-semibold">
          What Otie did
        </h2>
        {actions.length === 0 ? (
          <p className="mt-2 text-[15px] text-muted">
            When Otie adds, moves or sends something for you, it shows here.
          </p>
        ) : (
          <Group as="ul" className="mt-3">
            {actions.map((a) => (
              <li key={a.id} className="flex items-start gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-[15px] leading-snug ${a.undone ? "text-muted line-through" : ""}`}
                  >
                    {a.summary}
                  </p>
                  <p className="mt-0.5 text-[13px] text-muted">
                    {formatWhen(a.at, timeZone, now)}
                    {a.approved ? " · you approved it" : ""}
                  </p>
                </div>
                <ActionState action={a} canUndo={canUndo} />
              </li>
            ))}
          </Group>
        )}
      </section>

      {!canUndo && actions.some((a) => a.undoable) && (
        <Notice tone="info" className="mt-6">
          To undo something, ask Otie in your chat.
        </Notice>
      )}
    </Screen>
  );
}

function ActionState({ action: a, canUndo }: { action: ActionView; canUndo: boolean }) {
  if (a.undone) return <StatusChip tone="muted">Undone</StatusChip>;
  if (a.status === "failed") return <StatusChip tone="warn">Didn&rsquo;t work</StatusChip>;
  if (a.status === "started") return <StatusChip tone="muted">In progress</StatusChip>;
  if (a.undoable && canUndo) return <UndoButton id={a.id} label={a.summary} />;
  return <StatusChip tone="ok">{a.sent ? "Sent" : "Done"}</StatusChip>;
}
