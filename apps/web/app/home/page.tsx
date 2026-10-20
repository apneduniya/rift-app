import { BookOpen, CalendarDays, ChevronRight, Repeat, Bell } from "lucide-react";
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
import { loadShell } from "@/lib/shell";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../_components/app-shell";
import { say, talkPose } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import { buttonClass, Card, Notice, Skeleton, StatusChip } from "../_components/ui";
import { UndoButton } from "../approvals/answer-buttons";

export const metadata: Metadata = { title: "Home" };

/**
 * Home (MVP scope Part 6 C), in the approved Otie UI and the app shell (WP0's proof page): today
 * for this person, what waits for their yes, their live pages, and what Otie did recently, each
 * with Undo for 24 hours where an undo exists (an event Otie added to or moved on their own
 * calendar). Sent mail has no undo: it shows as sent.
 *
 * Same data and actions as before the restyle (bucket a). Calendar items and Tomorrow on Home,
 * Yes/No on the cards and "Asked of you" are WP1 (docs/design/otie-ui-integration.md §4.2).
 */
export default function HomePage() {
  return (
    <Suspense fallback={<HomeLoading />}>
      <Home />
    </Suspense>
  );
}

function HomeLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-4 w-40" />
      <Skeleton className="mt-4 h-14 w-2/3" />
      <div className="mt-12 grid gap-6 md:grid-cols-2">
        <Skeleton className="h-56 w-full rounded-card" />
        <Skeleton className="h-56 w-full rounded-card" />
      </div>
    </div>
  );
}

function greeting(now: Date, timeZone: string): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now),
  );
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

const plural = (n: number, w: string) => `${n} ${n === 1 ? w : `${w}s`}`;

/** The viewer's colour as the left bar on their own items (static classes for Tailwind). */
const BAR: Record<string, string> = {
  cinnamon: "before:bg-member-cinnamon",
  sage: "before:bg-member-sage",
  coral: "before:bg-member-coral",
  plum: "before:bg-member-plum",
  sky: "before:bg-member-sky",
  teal: "before:bg-member-teal",
  gold: "before:bg-member-gold",
  rose: "before:bg-member-rose",
};

async function Home() {
  const p = await requireMember();
  const now = new Date();
  const timeZone = await userTimeZone(db(), p.userId);
  const [today, { pending }, actions, profile, shell] = await Promise.all([
    todayItems(db(), p.userId, timeZone, now),
    listApprovals(db(), p.userId, now),
    recentActions(db(), p.userId, now),
    profileReady(db(), p.userId),
    loadShell(db(), p, now),
  ]);
  const first = p.displayName?.split(" ")[0];
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);
  const canUndo = portalActionsEnabled();
  const hello = greeting(now, timeZone);
  const n = today.length;
  const w = pending.length;
  const style = p.member?.style;
  const sub =
    n || w
      ? `${n ? `${plural(n, "thing")} on your list today` : "Nothing on your list today"}${w ? `, and ${w} ${w === 1 ? "needs" : "need"} your yes` : ""}.`
      : "Nothing on your list today.";
  const line =
    n || w
      ? say(style, {
          direct: `${n} today. ${w ? `${w} need your yes.` : "All clear."}`,
          warm: `${hello.replace("Good m", "M").replace("Good a", "A").replace("Good e", "E")}${first ? `, ${first}` : ""}! ${plural(n, "thing")} today${w ? `, and ${w} waiting for your yes` : ""}.`,
          playful: `${n} today${w ? `, ${w} need a yes` : ""}. Let's go.`,
        })
      : say(style, {
          direct: "Nothing today.",
          warm: `Nothing on your list today${first ? `, ${first}` : ""}.`,
          playful: "Nothing today. Enjoy it.",
        });
  const bar = (p.member?.colour && BAR[p.member.colour]) || "before:bg-member-none";

  return (
    <AppShell shell={shell} current="home">
      <PageHead
        eyebrow={date}
        title={`${hello}${first ? `, ${first}` : ""}`}
        sub={sub}
        pose={talkPose(style)}
        line={line}
      />
      <div className="otie-page">
        {profile && (
          <Link
            href="/profile"
            className="mb-6 flex min-h-14 items-center justify-between gap-3 rounded-card border border-white/95 bg-white/85 p-5 shadow-float backdrop-blur-lg hover:bg-white"
          >
            <span>
              <span className="block text-[16px] font-semibold">Your profile is ready</span>
              <span className="block text-[14px] text-ink-2">
                See what Otie learned from your mail, and say yes to what&rsquo;s right.
              </span>
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
          </Link>
        )}

        <div className="otie-cols otie-in">
          <div className="otie-stack">
            <Card
              id="today"
              title="Coming up today"
              meta={
                <Link href="/p/week" className={buttonClass.link}>
                  Family Week
                </Link>
              }
            >
              {today.length === 0 ? (
                <p className="text-ink-2">
                  No reminders or updates due today. Your calendars are on{" "}
                  <Link
                    href="/p/week"
                    className="font-semibold text-sky-ink underline underline-offset-4"
                  >
                    Family Week
                  </Link>
                  .
                </p>
              ) : (
                <ol className="flex flex-col gap-2.5" aria-label="Today">
                  {today.map((t) => (
                    <li
                      key={`${t.kind}:${t.at.toISOString()}:${t.text}`}
                      className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3"
                    >
                      <span className="text-[13px] font-semibold text-ink-2 tabular-nums">
                        {formatWhen(t.at, timeZone, now)}
                      </span>
                      <span
                        className={`relative flex items-center gap-2.5 rounded-[12px] bg-subtle py-[11px] pr-3.5 pl-4.5 before:absolute before:top-2 before:bottom-2 before:left-0 before:w-1 before:rounded-sm ${bar}`}
                      >
                        {t.kind === "reminder" ? (
                          <Bell aria-hidden className="size-4 shrink-0 text-muted" />
                        ) : (
                          <Repeat aria-hidden className="size-4 shrink-0 text-muted" />
                        )}
                        <span className="min-w-0 flex-1 font-semibold">{t.text}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Card>

            <Card id="pages" title="Your live pages" meta="Family only">
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <li>
                  <Link href="/p/week" className="otie-tile">
                    <CalendarDays aria-hidden className="size-5 text-ink-2" strokeWidth={1.8} />
                    <span className="block font-semibold">Family Week</span>
                    <span className="block text-[14px] text-ink-2">
                      Who does what this week, in everyone&rsquo;s colour.
                    </span>
                  </Link>
                </li>
                {shell.schools.map((c) => (
                  <li key={c.key}>
                    <Link href={`/p/school/${c.key}`} className="otie-tile">
                      <BookOpen aria-hidden className="size-5 text-ink-2" strokeWidth={1.8} />
                      <span className="block font-semibold">
                        {c.me ? "My school" : `School · ${c.name}`}
                      </span>
                      <span className="block text-[14px] text-ink-2">
                        Homework, tests, forms and school news.
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          <div className="otie-stack">
            <Card
              id="waiting"
              title="Waiting for your yes"
              meta={
                <Link href="/approvals" className={buttonClass.link}>
                  All approvals
                </Link>
              }
            >
              {pending.length === 0 ? (
                <p className="text-ink-2">Nothing is waiting for your yes.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {pending.slice(0, 3).map((a) => (
                    <li key={a.id}>
                      <Link
                        href="/approvals"
                        className="flex min-h-14 items-center gap-3 py-3 hover:text-sky-ink"
                      >
                        <span className="min-w-0 flex-1 truncate font-semibold">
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
                        className="flex min-h-12 items-center py-3 text-ink-2 hover:text-ink"
                      >
                        {pending.length - 3} more
                      </Link>
                    </li>
                  )}
                </ul>
              )}
            </Card>

            <Card id="done" title="What Otie did">
              {actions.length === 0 ? (
                <p className="text-ink-2">
                  When Otie adds, moves or sends something for you, it shows here.
                </p>
              ) : (
                <>
                  <ul className="divide-y divide-line">
                    {actions.map((a) => (
                      <li key={a.id} className="flex items-start gap-3 py-3">
                        <div className="min-w-0 flex-1">
                          <p
                            className={`leading-snug ${a.undone ? "text-muted line-through" : ""}`}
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
                  </ul>
                  {/* Ported wording (integration doc §6.1): the prototype says "You can undo
                      anything for 24 hours"; only calendar changes on your own calendar can. */}
                  <p className="mt-2.5 text-[13px] text-muted">
                    Calendar changes Otie made for you can be undone for 24 hours. Sent mail
                    can&rsquo;t be.
                  </p>
                </>
              )}
            </Card>
          </div>
        </div>

        {!canUndo && actions.some((a) => a.undoable) && (
          <Notice tone="info" className="mt-6">
            To undo something, ask Otie in your chat.
          </Notice>
        )}
      </div>
    </AppShell>
  );
}

function ActionState({ action: a, canUndo }: { action: ActionView; canUndo: boolean }) {
  if (a.undone) return <StatusChip tone="muted">Undone</StatusChip>;
  if (a.status === "failed") return <StatusChip tone="warn">Didn&rsquo;t work</StatusChip>;
  if (a.status === "started") return <StatusChip tone="muted">In progress</StatusChip>;
  if (a.undoable && canUndo) return <UndoButton id={a.id} label={a.summary} />;
  return <StatusChip tone="ok">{a.sent ? "Sent" : "Done"}</StatusChip>;
}
