import { Sparkles } from "lucide-react";
import Link from "next/link";
import type { WeekCard, WeekDay, WeekView } from "@/lib/week";
import { Banner, buttonClass, Card, EmptyState } from "../../../_components/ui";
import { refreshWeek } from "../actions";
import { dimFor, tone } from "./colour";
import { WeekFilter } from "./week-filter";

/**
 * Family Week's body in the approved UI (prototype `#/p/week`): what changed since you last
 * looked, a calendar that couldn't be read, the people filter, then the seven days as columns
 * (wider screens) or one day at a time with day tabs (phones), and "Needs a look". Every item is
 * a link to its drawer (`?item=`), where the handover is. Server-rendered; works without
 * JavaScript except the people filter.
 */
export const itemHref = (id: string, day: string | null) =>
  `/p/week?item=${id}${day ? `&day=${day}` : ""}`;

export function WeekBoard({ week, day }: { week: WeekView; day: string | null }) {
  const owners = new Set(week.days.flatMap((d) => d.cards.map((c) => c.owner.id)));
  const index = new Map(week.people.map((p, n) => [p.id, n]));
  const empty = week.days.every((d) => d.cards.length === 0);
  const shown = week.days.find((d) => d.date === day) ?? week.days[0];
  const item = (c: WeekCard, big = false) => (
    <Item
      key={c.id}
      card={c}
      big={big}
      href={itemHref(c.id, day)}
      dim={dimFor(index.get(c.owner.id) ?? -1)}
    />
  );
  return (
    <>
      {week.changes.length > 0 && (
        <section
          aria-labelledby="changed"
          className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-white px-3.5 py-3 shadow-card"
        >
          <h2 id="changed" className="mr-1 text-[13px] font-semibold text-ink-2">
            Changed since you last looked
          </h2>
          <ul className="contents">
            {week.changes.slice(0, 4).map((c) => (
              <li key={c.text} className="max-w-full">
                {c.itemId ? (
                  <Link
                    href={itemHref(c.itemId, day)}
                    scroll={false}
                    className="otie-hit inline-flex min-h-[26px] max-w-full items-center rounded-[13px] bg-[#efede8] px-2.5 py-[3px] text-[13px] font-semibold text-ink-2 hover:bg-sky-bg hover:text-sky-ink"
                  >
                    {c.text}
                  </Link>
                ) : (
                  <span className="inline-flex min-h-[26px] max-w-full items-center rounded-[13px] bg-[#efede8] px-2.5 py-[3px] text-[13px] font-semibold text-ink-2">
                    {c.text}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {week.notUpdated.length > 0 && (
        <div className="mt-3.5">
          <Banner
            tone="bad"
            title={`Couldn’t update ${week.notUpdated.join(", ")} just now`}
            action={
              <form action={refreshWeek}>
                <button type="submit" className={buttonClass.small}>
                  Try now
                </button>
              </form>
            }
          >
            Those items are as they were at the last good read.
          </Banner>
        </div>
      )}

      {empty && week.firstRead ? (
        <div className="mt-6" aria-live="polite">
          <Card>
            <EmptyState title="Reading your calendar…">
              The first read takes a few seconds to a minute. This page fills in by itself.
            </EmptyState>
          </Card>
        </div>
      ) : empty ? (
        <div className="mt-6" aria-live="polite">
          <Card>
            <EmptyState title="Nothing on the calendar this week.">
              When a connected calendar has something on, it shows here in its owner&rsquo;s colour.
            </EmptyState>
          </Card>
        </div>
      ) : (
        <WeekFilter people={week.people.map((p) => ({ ...p, owns: owners.has(p.id) }))}>
          <div className="hidden overflow-x-auto overscroll-x-contain pb-1.5 tab:block">
            <ol
              aria-label="This week"
              className="grid min-w-[930px] grid-cols-[repeat(7,minmax(128px,1fr))] gap-2.5"
            >
              {week.days.map((d) => (
                <DayColumn key={d.date} day={d}>
                  {d.cards.map((c) => item(c))}
                </DayColumn>
              ))}
            </ol>
          </div>

          {shown ? (
            <div className="tab:hidden">
              <nav
                aria-label="Day"
                className="mb-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]"
              >
                {week.days.map((d) => (
                  <Link
                    key={d.date}
                    href={`/p/week?day=${d.date}`}
                    scroll={false}
                    aria-current={d.date === shown.date ? "page" : undefined}
                    className="flex min-h-11 flex-none items-center rounded-control border border-line bg-white px-3 text-[14px] font-semibold text-ink-2 aria-[current=page]:border-brand aria-[current=page]:bg-brand aria-[current=page]:text-white"
                  >
                    {d.today ? "Today" : `${d.weekday} ${d.dayOfMonth}`}
                  </Link>
                ))}
              </nav>
              <section aria-label={shown.today ? `Today, ${shown.label}` : shown.label}>
                {shown.cards.length === 0 ? (
                  <p className="text-ink-2">Nothing on this day.</p>
                ) : (
                  <ul className="grid grid-cols-1 gap-2.5">
                    {shown.cards.map((c) => (
                      <li key={c.id}>{item(c, true)}</li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          ) : null}
        </WeekFilter>
      )}

      {!empty && (
        <div className="mt-6">
          <Card title="Needs a look" id="flags">
            {week.flags.length === 0 ? (
              <p className="text-ink-2">Nothing. Every item has an owner and nothing clashes.</p>
            ) : (
              <ul className="grid grid-cols-1 gap-2.5">
                {week.flags.map((f) => (
                  <li
                    key={f.text}
                    className="flex flex-wrap items-center gap-3 rounded-[14px] border border-line bg-white px-3.5 py-3"
                  >
                    <span className="min-w-[200px] flex-1 text-[14px]">
                      <b className="block">
                        {f.kind === "clash" ? "Clash" : "Pickup gap"} · {f.when}
                      </b>
                      {f.detail}
                      {f.free.length > 0 &&
                        ` ${f.free.join(" and ")} ${f.free.length > 1 ? "are" : "is"} free.`}
                    </span>
                    {f.itemId ? (
                      <Link
                        href={itemHref(f.itemId, day)}
                        scroll={false}
                        className={
                          f.kind === "pickup_gap" ? buttonClass.smallDark : buttonClass.small
                        }
                      >
                        {f.kind === "pickup_gap" ? "Find someone" : "Ask someone"}
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      <p className="mt-8 text-[14px] text-muted">
        Only your family can open this page. Busy-only calendars show &ldquo;Busy&rdquo;, never what
        it is.
      </p>
    </>
  );
}

function DayColumn({ day, children }: { day: WeekDay; children: React.ReactNode }) {
  return (
    <li
      aria-label={day.today ? `${day.label}, today` : day.label}
      className={`flex min-h-[440px] flex-col gap-2 rounded-2xl px-2 py-2.5 ${day.today ? "bg-white shadow-[inset_0_0_0_1px_var(--color-line)]" : "bg-[#f7f5f1]"}`}
    >
      <div
        className={`flex items-baseline justify-between px-1 pt-0.5 pb-1 text-[13px] font-semibold ${day.today ? "text-sky-ink" : "text-muted"}`}
      >
        <span>{day.weekday}</span>
        <span>{day.today ? "Today" : day.dayOfMonth}</span>
      </div>
      {day.cards.length === 0 ? <span className="p-1 text-[13px] text-muted">Free</span> : children}
    </li>
  );
}

/** One item (prototype `.wk-it`): time and owner, title, where, and its tags. */
function Item({
  card: c,
  href,
  big,
  dim,
}: {
  card: WeekCard;
  href: string;
  big: boolean;
  dim: string;
}) {
  const t = tone(c.busy ? null : c.owner.colour);
  const ring = c.ask
    ? tone(c.ask.to.colour).ring
    : c.flag
      ? "shadow-[inset_0_0_0_2px_#d9480f]"
      : "";
  const label = `${c.title}, ${c.time}, ${c.owner.name}${c.ask ? `. Asked ${c.ask.to.name}` : ""}${c.flag ? `. ${c.flag.kind === "clash" ? "Clash" : "Pickup gap"}` : ""}`;
  const sub = c.location ?? (c.busy ? c.source : null);
  return (
    <Link
      href={href}
      scroll={false}
      aria-label={label}
      className={`relative block w-full rounded-[11px] text-left transition-[transform,box-shadow,opacity] duration-150 ease-(--ease-quint) before:absolute before:top-[7px] before:bottom-[7px] before:left-0 before:w-1 before:rounded-sm hover:-translate-y-px hover:shadow-card ${t.tint} ${t.bar} ${ring} ${dim} ${big ? "py-3 pr-3.5 pl-4.5" : "py-2 pr-2.5 pl-3.5"}`}
    >
      <span className="block text-[12px] font-semibold text-ink-2 tabular-nums">
        {c.start} · {c.owner.name}
      </span>
      <span
        className={`mt-0.5 block leading-tight font-semibold ${big ? "text-[15px]" : "text-[14px]"} ${c.busy ? "text-ink-2" : ""}`}
      >
        {c.title}
      </span>
      {sub ? <span className="mt-0.5 block text-[12px] text-ink-2">{sub}</span> : null}
      {c.otie || c.was || c.ask || c.flag || c.stale ? (
        <span className="mt-1.5 flex flex-wrap gap-1">
          {c.otie ? (
            <Tag className="bg-sky-bg text-sky-ink">
              <Sparkles aria-hidden className="size-3" />
              Otie added
            </Tag>
          ) : null}
          {c.was ? <Tag className="bg-white/75 text-ink-2">was {c.was.name}&rsquo;s</Tag> : null}
          {c.ask ? <Tag className="bg-white/75 text-ink-2">asked {c.ask.to.name}</Tag> : null}
          {c.flag ? (
            <Tag className="bg-bad-bg text-danger">
              {c.flag.kind === "clash" ? "Clash" : "Pickup gap"}
            </Tag>
          ) : null}
          {c.stale ? <Tag className="bg-warn-bg text-warn">Not updated</Tag> : null}
        </span>
      ) : null}
    </Link>
  );
}

function Tag({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex min-h-5 items-center gap-1 rounded-full px-[7px] text-[11px] font-semibold whitespace-nowrap ${className}`}
    >
      {children}
    </span>
  );
}
