import { AlertTriangle, ArrowLeftRight, RefreshCw, Sparkles } from "lucide-react";
import type { WeekCard, WeekPerson, WeekView } from "@/lib/week";
import { buttonClass, memberColourClass, Notice } from "../../../_components/ui";
import { giveItem, refreshWeek } from "../actions";

/**
 * The page body: the "updated" line and Refresh, what changed since you last looked, what needs
 * a hand (clashes, pickups), then the week. Phones get one day after another; wider screens get
 * the seven-day grid by person (the demo's Week screen). Every item shows its one owner in their
 * colour. Server-rendered; the forms work without JavaScript.
 */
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

const text = (p: WeekPerson) => (p.colour ? memberColourClass[p.colour]?.text : "") ?? "";
const dot = (p: WeekPerson) => (p.colour ? memberColourClass[p.colour]?.bg : "bg-sage") ?? "";

export function WeekBoard({ week }: { week: WeekView }) {
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px] text-muted">
        <span role="status">
          {week.updated[0]?.toUpperCase()}
          {week.updated.slice(1)}
          {week.refreshing ? " · refreshing" : ""}
        </span>
        <form action={refreshWeek}>
          <button type="submit" className={buttonClass.small}>
            <RefreshCw aria-hidden className="size-4" />
            Refresh
          </button>
        </form>
      </div>

      {week.notUpdated.length > 0 && (
        <Notice className="mt-5">
          Couldn&rsquo;t update {week.notUpdated.join(", ")} just now. Those items are as they were
          at the last good read.
        </Notice>
      )}

      {week.changes.length > 0 && (
        <section aria-labelledby="changed" className="mt-6 rounded-2xl bg-brand-tint/50 px-4 py-3">
          <h2
            id="changed"
            className="text-[13px] font-semibold tracking-wide text-accent uppercase"
          >
            Changed since you last looked
          </h2>
          <ul className="mt-2 space-y-1 text-[15px]">
            {week.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </section>
      )}

      {week.flags.length > 0 && (
        <section aria-labelledby="flags" className="mt-6">
          <h2 id="flags" className="text-[13px] font-semibold tracking-wide text-muted uppercase">
            Needs a hand
          </h2>
          <ul className="mt-2 space-y-2">
            {week.flags.map((f) => (
              <li key={f.text} className="flex gap-2.5 rounded-xl bg-warn-bg px-4 py-3 text-warn">
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>
                  {f.text}
                  {f.free.length > 0 &&
                    ` ${f.free.join(" and ")} ${f.free.length > 1 ? "are" : "is"} free.`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <People people={week.people} />

      <div className="mt-6 space-y-7 md:hidden">
        {week.days.map((d) => (
          <section key={d.date} aria-label={d.label}>
            <h2
              className={`text-[13px] font-semibold tracking-wide uppercase ${d.today ? "text-accent" : "text-muted"}`}
            >
              {d.today ? `Today · ${d.label}` : d.label}
            </h2>
            {d.cards.length === 0 ? (
              <p className="mt-2 text-[15px] text-muted">Nothing on.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {d.cards.map((c) => (
                  <li key={c.id}>
                    <Item card={c} people={week.people} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      <Grid week={week} />

      <p className="mt-10 flex items-center gap-2 text-[14px] text-muted">
        Only your family can open this page. Busy-only calendars show &ldquo;Busy&rdquo;, never what
        it is.
      </p>
    </>
  );
}

function People({ people }: { people: WeekPerson[] }) {
  return (
    <ul aria-label="Family" className="mt-6 flex flex-wrap gap-x-4 gap-y-2 text-[14px]">
      {people.map((p) => (
        <li key={p.id} className="flex items-center gap-1.5">
          <span aria-hidden className={`size-2.5 rounded-full ${dot(p)}`} />
          <span className={`font-medium ${text(p)}`}>{p.name}</span>
          {p.me && <span className="text-muted">(you)</span>}
        </li>
      ))}
    </ul>
  );
}

function Item({
  card,
  people,
  compact = false,
}: {
  card: WeekCard;
  people: WeekPerson[];
  compact?: boolean;
}) {
  const bar = card.owner.colour ? BAR[card.owner.colour] : "before:bg-sage";
  return (
    <article
      aria-label={`${card.title}, ${card.time}, ${card.owner.name}`}
      className={`relative overflow-hidden rounded-xl border border-line bg-white pl-4 before:absolute before:inset-y-0 before:left-0 before:w-1.5 ${bar} ${compact ? "py-2 pr-2 text-[13px]" : "py-3 pr-3 text-[15px]"} ${card.busy ? "bg-subtle" : ""}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`font-semibold text-ink ${card.busy ? "text-muted" : ""}`}>{card.title}</p>
          <p className="text-muted">{card.time}</p>
          {compact && card.was && <p className="text-muted">was {card.was.name}&rsquo;s</p>}
        </div>
        {/* In the grid the row names the owner; the colour bar still shows it. */}
        {!compact && (
          <p className={`shrink-0 text-right font-semibold ${text(card.owner)}`}>
            {card.owner.name}
            {card.was && (
              <span className="block text-[13px] font-normal text-muted">
                was {card.was.name}&rsquo;s
              </span>
            )}
          </p>
        )}
      </div>
      {!compact && (
        <p className="mt-1 text-[13px] text-muted">
          {card.otie && (
            <span className="mr-1.5 inline-flex items-center gap-1 font-medium text-accent">
              <Sparkles aria-hidden className="size-3.5" />
              Added by Otie, from {card.otie} ·
            </span>
          )}
          {card.source} · {card.stale ? "not updated" : card.checked}
        </p>
      )}
      {!compact && card.canChangeOwner && <GiveTo card={card} people={people} />}
    </article>
  );
}

function GiveTo({ card, people }: { card: WeekCard; people: WeekPerson[] }) {
  const others = people.filter((p) => p.id !== card.owner.id);
  if (others.length === 0) return null;
  return (
    <details className="mt-2 text-[14px]">
      <summary className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 font-medium text-ink">
        <ArrowLeftRight aria-hidden className="size-4" />
        Give to someone else
      </summary>
      <form action={giveItem} className="mt-1 flex flex-wrap items-center gap-2">
        <input type="hidden" name="item" value={card.id} />
        <label className="sr-only" htmlFor={`to-${card.id}`}>
          Who takes {card.title}
        </label>
        <select
          id={`to-${card.id}`}
          name="member"
          className="min-h-11 rounded-lg border border-line-strong bg-white px-3 text-[15px]"
        >
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="submit" className={buttonClass.small}>
          Give it
        </button>
      </form>
    </details>
  );
}

/** Seven days by person, on wider screens. */
function Grid({ week }: { week: WeekView }) {
  return (
    <div className="mt-6 hidden overflow-x-auto rounded-2xl border border-line bg-white md:block">
      <table className="w-full table-fixed border-collapse text-left">
        <caption className="sr-only">The week by person</caption>
        <thead>
          <tr>
            <th
              scope="col"
              className="w-28 border-b border-line bg-subtle p-3 text-[13px] text-muted"
            >
              <span className="sr-only">Person</span>
            </th>
            {week.days.map((d) => (
              <th
                key={d.date}
                scope="col"
                className={`border-b border-l border-line p-3 text-center text-[13px] font-medium ${d.today ? "bg-brand-tint/60 text-ink" : "bg-subtle text-muted"}`}
              >
                {d.label.split(" ")[0]?.slice(0, 3)}
                <span className="block text-[18px] font-semibold text-ink">
                  {d.label.split(" ")[1]}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {week.people.map((p) => (
            <tr key={p.id}>
              <th
                scope="row"
                className={`border-b border-line p-3 align-top text-[14px] font-semibold ${text(p)}`}
              >
                {p.name}
              </th>
              {week.days.map((d) => (
                <td key={d.date} className="border-b border-l border-line p-1.5 align-top">
                  <div className="space-y-1.5">
                    {d.cards
                      .filter((c) => c.owner.id === p.id)
                      .map((c) => (
                        <Item key={c.id} card={c} people={week.people} compact />
                      ))}
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
