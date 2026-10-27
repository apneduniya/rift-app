import { Bell, BookOpen, CalendarDays, ChevronRight, Luggage, Repeat } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import {
  type ActionView,
  type ApprovalView,
  listApprovals,
  recentActions,
  todayItems,
  userTimeZone,
} from "@/lib/activity";
import { cardParts, yesLabel } from "@/lib/approval-card";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { portalActionsEnabled } from "@/lib/portal-actions";
import { profileReady } from "@/lib/profile";
import { loadSchoolPage, schoolTile } from "@/lib/school";
import { loadShell } from "@/lib/shell";
import { loadTripPage, tripTileStatus, type TripView } from "@/lib/trip";
import type { AskForYou, WeekCard, WeekPeek } from "@/lib/week";
import { peekFamilyWeek } from "@/lib/week";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../_components/app-shell";
import { say, talkPose } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import { buttonClass, Card, MemberAvatar, Notice, Skeleton, StatusChip } from "../_components/ui";
import { AnswerButtons, UndoButton } from "../approvals/answer-buttons";
import { BudgetMeter } from "../p/trip/[id]/_components/trip-board";
import { tone } from "../p/week/_components/colour";
import { AnswerButtons as AskAnswerButtons } from "../p/week/_components/handover";

export const metadata: Metadata = { title: "Home" };

/**
 * Home (MVP scope Part 6 C) in the approved Otie UI (integration doc §4.2, WP1): today for this
 * person (their own calendar items from Family Week, reminders and routines, with a "now" line),
 * tomorrow (their items, and pickup gaps for parents), what's asked of them (Family Week asks,
 * answered here as in chat), what waits for their yes (Yes and No inline), their live pages, and
 * what Otie did, with Undo for 24 hours where an undo exists (an event Otie added to or moved on
 * their own calendar). Sent mail has no undo: it shows as sent. Home only reads Family Week: it
 * never records a look or asks for a refresh.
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

const clock = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone })
    .format(d)
    .replace(":00", "");

/** One row of the Today / Tomorrow timeline. */
interface Row {
  key: string;
  at: Date;
  time: string;
  title: string;
  sub: string | null;
  source: string;
  kind: "calendar" | "reminder" | "routine" | "gap";
  colour: string | null;
  href: string | null;
}

const weekRow = (c: WeekCard, kind: Row["kind"] = "calendar", sub?: string): Row => ({
  key: c.id,
  at: c.startsAt,
  time: c.start,
  title: c.title,
  sub: sub ?? c.location,
  source: c.source,
  kind,
  colour: kind === "gap" ? null : c.owner.colour,
  href: `/p/week?item=${c.id}`,
});

async function Home() {
  const p = await requireMember();
  const now = new Date();
  const timeZone = await userTimeZone(db(), p.userId);
  const [today, { pending }, actions, profile, shell, week] = await Promise.all([
    todayItems(db(), p.userId, timeZone, now),
    listApprovals(db(), p.userId, now),
    recentActions(db(), p.userId, now),
    profileReady(db(), p.userId),
    loadShell(db(), p, now),
    peekFamilyWeek(db(), p.userId, now),
  ]);
  // A Trip tile per trip that isn't over yet (ADR-0029, H5); none when there isn't one.
  const trips = (
    await Promise.all(shell.trips.map((t) => loadTripPage(db(), p.userId, t.id, now)))
  ).flatMap((t) => (t.kind === "trip" ? [t.view] : []));
  // School tiles show counts from the stored page (no refresh asked: only opening the page does).
  const schoolTiles = new Map(
    (
      await Promise.all(
        shell.schools.map((c) => loadSchoolPage(db(), p.userId, c.key, now, { refresh: false })),
      )
    ).flatMap((s) => (s.kind === "page" ? [[s.view.child.key, schoolTile(s.view)] as const] : [])),
  );
  const first = p.displayName?.split(" ")[0];
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);
  const canAct = portalActionsEnabled();
  const hello = greeting(now, timeZone);
  const colour = p.member?.colour ?? null;

  const todayRows: Row[] = [
    ...(week?.today ?? []).map((c) => weekRow(c)),
    ...today.map((t): Row => ({
      key: `${t.kind}:${t.at.toISOString()}:${t.text}`,
      at: t.at,
      time: clock(t.at, timeZone),
      title: t.text,
      sub: null,
      source: t.kind === "reminder" ? "Reminder" : "Automation",
      kind: t.kind,
      colour,
      href: null,
    })),
  ].toSorted((a, b) => a.at.getTime() - b.at.getTime());
  const tomorrowRows: Row[] = [
    ...(week?.tomorrow ?? []).map((c) => weekRow(c)),
    ...(week?.gaps ?? []).map((g) => weekRow(g.card, "gap", g.detail)),
  ].toSorted((a, b) => a.at.getTime() - b.at.getTime());
  const asks = week?.asks ?? [];

  const n = todayRows.length;
  const w = pending.length;
  const style = p.member?.style;
  const sub =
    n || w
      ? `${n ? `${plural(n, "thing")} on your list today` : "Nothing on your list today"}${w ? `, and ${w} ${w === 1 ? "needs" : "need"} your yes` : ""}.`
      : tomorrowRows.length
        ? "Nothing on your list today. Tomorrow is below."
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
  // Below 1100 px one column: asks, then approvals, today, pages, what Otie did (prototype).
  const span = asks.length > 0 && w > 0 ? "desk:row-span-2" : "";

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

        <div className="otie-in grid grid-cols-1 items-stretch gap-6 desk:grid-flow-row-dense desk:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
          <Card
            id="today"
            title="Today"
            className={`order-3 desk:order-none desk:col-start-1 ${span}`}
            meta={
              <Link href="/p/week" className={buttonClass.link}>
                Family Week
              </Link>
            }
          >
            <ol className="flex flex-col gap-2.5" aria-label="Today">
              {/* "Now" sits before the first item still to come (prototype `.tl-now`). */}
              {todayRows
                .filter((r) => r.at < now)
                .map((r) => (
                  <TimelineRow key={r.key} row={r} />
                ))}
              <NowLine label={clock(now, timeZone)} />
              {todayRows
                .filter((r) => r.at >= now)
                .map((r) => (
                  <TimelineRow key={r.key} row={r} />
                ))}
              {todayRows.length === 0 && (
                <li className="text-ink-2">Nothing else on your list today.</li>
              )}
            </ol>
            {tomorrowRows.length > 0 && (
              <>
                <p className="mt-4 mb-0.5 text-[13px] font-semibold text-muted">Tomorrow</p>
                <ol className="flex flex-col gap-2.5" aria-label="Tomorrow">
                  {tomorrowRows.map((r) => (
                    <TimelineRow key={r.key} row={r} />
                  ))}
                </ol>
              </>
            )}
          </Card>

          <Card
            id="pages"
            title="Your live pages"
            meta="Family only"
            className="order-4 desk:order-none desk:col-start-1"
          >
            <ul className="grid grid-cols-1 gap-3 tab:grid-cols-2">
              <li>
                <Link href="/p/week" className="otie-tile">
                  <span className="flex min-w-0 items-center gap-2 font-semibold wrap-anywhere">
                    <CalendarDays
                      aria-hidden
                      className="size-4.5 shrink-0 text-ink-2"
                      strokeWidth={1.8}
                    />
                    Family Week
                  </span>
                  {week ? (
                    <MiniWeek days={week.days} />
                  ) : (
                    <span className="block text-[14px] text-ink-2">
                      Who does what this week, in everyone&rsquo;s colour.
                    </span>
                  )}
                  <span className="mt-auto text-[13px] text-ink-2">{weekStatus(week)}</span>
                </Link>
              </li>
              {shell.schools.map((c) => (
                <li key={c.key}>
                  <Link href={`/p/school/${c.key}`} className="otie-tile">
                    <span className="flex min-w-0 items-center gap-2 font-semibold wrap-anywhere">
                      <BookOpen
                        aria-hidden
                        className="size-4.5 shrink-0 text-ink-2"
                        strokeWidth={1.8}
                      />
                      {c.me ? "My school" : `School · ${c.name}`}
                    </span>
                    <SchoolTileBody tile={schoolTiles.get(c.key)} />
                  </Link>
                </li>
              ))}
              {trips.map((t) => (
                <li key={t.id}>
                  <TripTile view={t} label={shell.trips.find((x) => x.id === t.id)?.label} />
                </li>
              ))}
            </ul>
          </Card>

          {asks.length > 0 && (
            <Card
              id="asked"
              title="Asked of you"
              glass
              className="order-1 desk:order-none desk:col-start-2"
            >
              <ul className="grid gap-4">
                {asks.map((a) => (
                  <AskRow key={a.id} ask={a} canAct={canAct} />
                ))}
              </ul>
            </Card>
          )}

          <Card
            id="waiting"
            title="Waiting for your yes"
            className="order-2 desk:order-none desk:col-start-2"
            meta={
              <Link href="/approvals" className={buttonClass.link}>
                All approvals
              </Link>
            }
          >
            {pending.length === 0 ? (
              <p className="text-ink-2">Nothing is waiting for your yes.</p>
            ) : (
              <ul>
                {pending.slice(0, 3).map((a) => (
                  <MiniApproval
                    key={a.id}
                    a={a}
                    when={formatWhen(a.createdAt, timeZone, now)}
                    canAct={canAct}
                  />
                ))}
                {pending.length > 3 && (
                  <li className="border-t border-[#eeece7] pt-3">
                    <Link href="/approvals" className={buttonClass.link}>
                      {pending.length - 3} more
                    </Link>
                  </li>
                )}
              </ul>
            )}
            {!canAct && pending.length > 0 && (
              <p className="mt-2 text-[13px] text-muted">Answer these in your WhatsApp chat.</p>
            )}
          </Card>

          <Card
            id="done"
            title="What Otie did"
            className="order-5 desk:order-none desk:col-start-2"
          >
            {actions.length === 0 ? (
              <p className="text-ink-2">
                When Otie adds, moves or sends something for you, it shows here.
              </p>
            ) : (
              <>
                <ul>
                  {actions.map((a) => (
                    <li
                      key={a.id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-[#eeece7] py-3 first:border-t-0 first:pt-0.5"
                    >
                      <span
                        className={`text-[14px] font-medium ${a.undone ? "text-muted line-through" : ""}`}
                      >
                        {a.summary}
                      </span>
                      <span className="row-span-2 self-center">
                        <ActionState action={a} canUndo={canAct} />
                      </span>
                      <span className="text-[12px] text-muted">
                        {formatWhen(a.at, timeZone, now)}
                        {a.approved ? " · you approved it" : ""}
                      </span>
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

        {!canAct && actions.some((a) => a.undoable) && (
          <Notice tone="info" className="mt-6">
            To undo something, ask Otie in your chat.
          </Notice>
        )}
      </div>
    </AppShell>
  );
}

/** "Now" on the timeline, before the first item still to come (prototype `.tl-now`). */
function NowLine({ label }: { label: string }) {
  return (
    <li
      aria-label={`Now, ${label}`}
      className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3 text-[12px] font-semibold text-sky-ink"
    >
      <span>{label}</span>
      <i
        aria-hidden
        className="relative h-0.5 rounded-[1px] bg-sky before:absolute before:-top-[3px] before:-left-1 before:size-2 before:rounded-full before:bg-sky"
      />
    </li>
  );
}

function TimelineRow({ row: r }: { row: Row }) {
  const t = tone(r.colour);
  const Icon = r.kind === "reminder" ? Bell : r.kind === "routine" ? Repeat : CalendarDays;
  const body = (
    <>
      <span className="font-semibold">{r.title}</span>
      {r.sub ? <span className="text-[13px] text-ink-2">{r.sub}</span> : null}
      <span className="flex items-center gap-1.5 text-[13px] text-muted">
        <Icon aria-hidden className="size-3.5" />
        {r.kind === "gap" ? "Needs someone · Family Week" : r.source}
      </span>
    </>
  );
  const box =
    r.kind === "gap"
      ? "border-[1.5px] border-dashed border-[#b8b4ac] bg-white"
      : `${t.tint} ${t.bar} before:absolute before:top-2 before:bottom-2 before:left-0 before:w-1 before:rounded-sm`;
  const cls = `relative flex min-w-0 flex-col gap-0.5 rounded-control py-[11px] pr-3.5 pl-4.5 ${box}`;
  return (
    <li className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3">
      <span className="text-[13px] font-semibold text-ink-2 tabular-nums">{r.time}</span>
      {r.href ? (
        <Link href={r.href} className={`${cls} hover:brightness-[0.98]`}>
          {body}
        </Link>
      ) : (
        <span className={cls}>{body}</span>
      )}
    </li>
  );
}

/** The Family Week tile's mini week (prototype `.mini-wk`): a mark per item, in its colour. */
function MiniWeek({ days }: { days: WeekPeek["days"] }) {
  return (
    <span aria-hidden className="grid h-[46px] grid-cols-7 items-end gap-1">
      {days.map((d) => (
        <span key={d.date} className="flex h-full flex-col-reverse gap-[3px]">
          <b className="order-first text-center text-[10px] font-semibold text-muted">
            {d.weekday.slice(0, 1)}
          </b>
          {d.colours.slice(0, 4).map((c, n) => (
            <i key={n} className={`block h-1.5 rounded-[3px] ${tone(c).fill}`} />
          ))}
        </span>
      ))}
    </span>
  );
}

/** A trip's tile (prototype `COMP.pages`, `trip-`): dates, the budget meter, and the bookings. */
function TripTile({ view: t, label }: { view: TripView; label: string | undefined }) {
  return (
    <Link href={`/p/trip/${t.id}`} className="otie-tile">
      <span className="flex min-w-0 items-center gap-2 font-semibold wrap-anywhere">
        <Luggage aria-hidden className="size-4.5 shrink-0 text-ink-2" strokeWidth={1.8} />
        {label ?? t.title}
      </span>
      <span className="block">
        {t.dates ? <span className="block text-[13px] text-muted">{t.dates}</span> : null}
        {t.budget ? (
          <>
            <span aria-hidden className="mt-2 block">
              <BudgetMeter budget={t.budget} />
            </span>
            <span className="sr-only">
              {t.budget.booked} of {t.budget.planned} booked.
            </span>
          </>
        ) : null}
      </span>
      <span className="mt-auto text-[13px] text-ink-2">{tripTileStatus(t)}</span>
    </Link>
  );
}

/** Prototype: "1 due · 1 late", then a login check that's waiting or when it was updated. */
function SchoolTileBody({ tile }: { tile: ReturnType<typeof schoolTile> | undefined }) {
  if (!tile)
    return (
      <span className="block text-[14px] text-ink-2">Homework, tests, forms and school news.</span>
    );
  return (
    <>
      <span className="flex gap-4.5 text-[14px]">
        <span>
          <span className="text-[20px] font-semibold">{tile.due}</span>{" "}
          <span className="text-muted">due</span>
        </span>
        <span>
          <span className="text-[20px] font-semibold">{tile.late}</span>{" "}
          <span className="text-muted">late</span>
        </span>
      </span>
      <span className="mt-auto text-[13px] text-ink-2">{tile.status}</span>
    </>
  );
}

function weekStatus(week: WeekPeek | null): string {
  if (!week) return "Open it to see who does what.";
  if (week.unseen === null) return "Open it to see this week.";
  return week.unseen ? `${plural(week.unseen, "change")} since you looked` : "Up to date";
}

/** A Family Week ask waiting for this person's yes (prototype `.req`). */
function AskRow({ ask: a, canAct }: { ask: AskForYou; canAct: boolean }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
      <MemberAvatar name={a.askerName} colour={a.asker?.colour ?? null} />
      <div className="min-w-0">
        <p className="text-[14px]">
          <b>{a.askerName}</b>{" "}
          {a.take ? (
            <>
              would like to take <b>{a.title}</b> from you.
            </>
          ) : (
            <>
              asked you to take <b>{a.title}</b>
              {a.ownerName !== a.askerName ? ` (${a.ownerName}'s)` : ""}.
            </>
          )}
        </p>
        <p className="text-[14px] text-ink-2">
          <Link href={`/p/week?item=${a.itemId}`} className="otie-hit hover:underline">
            {a.when}
          </Link>
        </p>
        <div className="mt-2.5">
          {canAct ? (
            <AskAnswerButtons handoverId={a.id} take={a.take} small />
          ) : (
            <p className="text-[13px] text-muted">Answer it in your WhatsApp chat.</p>
          )}
        </div>
      </div>
    </li>
  );
}

/** One approval on Home (prototype `.mini-ap`): title, when, what, and No / Yes / Details. */
function MiniApproval({ a, when, canAct }: { a: ApprovalView; when: string; canAct: boolean }) {
  const parts = cardParts(a.card, a.capability);
  const to = parts.rows.find(([k]) => k === "To")?.[1];
  return (
    <li className="border-t border-[#eeece7] py-3.5 first:border-t-0 first:pt-1">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-[15px] font-semibold">{parts.title}</h3>
        <span className="shrink-0 text-[13px] text-muted">{when}</span>
      </div>
      <p className="mt-0.5 truncate text-[14px] text-ink-2">{to ? `To ${to}` : parts.label}</p>
      <div className="mt-2.5 flex flex-wrap items-start gap-2.5">
        {canAct ? (
          <AnswerButtons id={a.id} yesLabel={yesLabel(a.capability)} layout="compact" />
        ) : null}
        <Link
          href={`/approvals?focus=${a.id}#ap-${a.id}`}
          className={`${buttonClass.link} min-h-9`}
        >
          Details
        </Link>
      </div>
    </li>
  );
}

function ActionState({ action: a, canUndo }: { action: ActionView; canUndo: boolean }) {
  if (a.undone) return <StatusChip tone="muted">Undone</StatusChip>;
  if (a.status === "failed") return <StatusChip tone="warn">Didn&rsquo;t work</StatusChip>;
  if (a.status === "started") return <StatusChip tone="muted">In progress</StatusChip>;
  if (a.undoable && canUndo) return <UndoButton id={a.id} label={a.summary} />;
  return <StatusChip tone="ok">{a.sent ? "Sent" : "Done"}</StatusChip>;
}
