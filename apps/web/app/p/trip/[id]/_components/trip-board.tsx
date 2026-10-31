import type { ChatStyle } from "@rift/db";
import {
  BedDouble,
  Bus,
  Mail,
  MapPin,
  MessageCircle,
  Plane,
  Sparkles,
  Utensils,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { TripCard, TripView } from "@/lib/trip";
import { say } from "../../../../_components/otie";
import { Card, EmptyState, MemberAvatar, StatusChip } from "../../../../_components/ui";

/**
 * The Trip page body in the approved Otie UI (prototype `COMP.trip`, MVP scope flow E3; ADR-0029):
 * Flights and stay and Day by day on the left; Budget, One pick each and where it comes from on
 * the right. Server-rendered; an item opens as a drawer (`?item=<id>`).
 *
 * No Book button: Otie doesn't book or pay in v1 (C2). Ported wording, integration doc §6.1.
 * No "Shared with" toggles: there is no per-page sharing (C10); the family can open it.
 */
const KIND_ICON: Record<TripCard["kind"], LucideIcon> = {
  flight: Plane,
  stay: BedDouble,
  transport: Bus,
  activity: MapPin,
  meal: Utensils,
  other: Sparkles,
};

const TONE: Record<TripCard["status"], "ok" | "muted" | "line" | "bad"> = {
  booked: "ok",
  planned: "muted",
  free: "line",
  cancelled: "bad",
};

export const NO_BOOKING =
  "Otie doesn’t book or pay yet. Book it yourself, then forward the confirmation email to Otie and it shows up here.";

/** The page head's words (prototype `PAGES.trip.head`). */
export function tripHead(
  view: TripView,
  style: ChatStyle | null,
): { eyebrow: string; sub: ReactNode; actions: ReactNode; line: string } {
  const stay = view.bookings.find((b) => b.kind === "stay");
  const line = view.allBooked
    ? say(style, {
        direct: "Everything's booked.",
        warm: `The big things are booked. ${view.title} is going to be lovely.`,
        playful: "All booked. Now the fun part: packing.",
      })
    : stay && stay.status !== "booked"
      ? say(style, {
          direct: "The stay isn't booked.",
          warm: "The stay isn't booked yet.",
          playful: "No stay booked yet. Tent in the lobby?",
        })
      : view.bookings.length === 0
        ? say(style, {
            direct: "No bookings yet.",
            warm: "No bookings on this page yet. Forward the confirmations to me.",
            playful: "No bookings yet. Forward them over.",
          })
        : say(style, {
            direct: "Some things aren't booked.",
            warm: "Some things here aren't booked yet.",
            playful: "A few things still to book.",
          });
  return {
    eyebrow: view.dates ? `Trip · ${view.dates}` : "Trip",
    sub: (
      <span role="status">
        {view.summary ? `${view.summary} · ` : ""}
        {view.updated[0]?.toUpperCase()}
        {view.updated.slice(1)}
      </span>
    ),
    actions:
      view.travellers.length > 0 ? (
        <span className="inline-flex max-w-full flex-wrap items-center gap-2">
          <span className="flex -space-x-2" aria-hidden>
            {view.travellers.map((t) => (
              <MemberAvatar key={t.id} name={t.name} colour={t.colour} />
            ))}
          </span>
          <span className="min-w-0 text-[14px] font-semibold text-ink-2 wrap-anywhere">
            Going: {view.travellers.map((t) => t.name).join(", ")}
          </span>
        </span>
      ) : null,
    line,
  };
}

/** Booked so far against the budget (prototype `.meter`): a native <meter>, no inline width. */
export function BudgetMeter({
  budget,
  className = "",
}: {
  budget: NonNullable<TripView["budget"]>;
  className?: string;
}) {
  return (
    <meter
      className={`block h-2.5 w-full appearance-none overflow-hidden rounded-full bg-mist [&::-moz-meter-bar]:bg-sky [&::-webkit-meter-bar]:rounded-full [&::-webkit-meter-bar]:border-0 [&::-webkit-meter-bar]:bg-mist [&::-webkit-meter-optimum-value]:rounded-full [&::-webkit-meter-optimum-value]:bg-sky ${className}`}
      min={0}
      max={Math.max(budget.plannedMinor, 1)}
      value={Math.min(budget.bookedMinor, budget.plannedMinor)}
      aria-label="Booked so far"
    >
      {budget.booked} of {budget.planned}
    </meter>
  );
}

function SourceIcon({ kind }: { kind: TripCard["sourceKind"] }) {
  const Icon = kind === "mail" ? Mail : MessageCircle;
  return <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.8} />;
}

function Status({ card }: { card: TripCard }) {
  return <StatusChip tone={TONE[card.status]}>{card.statusText}</StatusChip>;
}

function itemHref(view: TripView, card: TripCard) {
  return `/p/trip/${view.id}?item=${card.id}`;
}

function Booking({ view, card }: { view: TripView; card: TripCard }) {
  const Icon = KIND_ICON[card.kind];
  return (
    <article className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-1">
      <span
        aria-hidden
        className="row-span-2 mt-0.5 flex size-9 items-center justify-center rounded-[10px] bg-mist"
      >
        <Icon className="size-4.5 text-ink-2" strokeWidth={1.8} />
      </span>
      <h3 className="min-w-0 font-semibold">
        <Link href={itemHref(view, card)} scroll={false} className="otie-hit hover:underline">
          {card.title}
        </Link>
      </h3>
      <span className="row-span-2 flex flex-col items-end gap-1">
        <Status card={card} />
        {card.price ? <span className="text-[13px] text-muted">{card.price}</span> : null}
      </span>
      <p className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
        {card.when ? <span>{card.when}</span> : null}
        {card.detail ? <span>{card.detail}</span> : null}
        {card.reference ? <span>Ref {card.reference}</span> : null}
        {card.cancelBy && card.status !== "cancelled" ? (
          <span>Free cancellation until {card.cancelBy}</span>
        ) : null}
        <span className="inline-flex items-center gap-1">
          <SourceIcon kind={card.sourceKind} />
          {card.source}
        </span>
      </p>
    </article>
  );
}

function DayItem({ view, card }: { view: TripView; card: TripCard }) {
  // Phones: the status goes under the title, so long titles keep their width.
  return (
    <article className="grid grid-cols-[3.75rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 tab:grid-cols-[4.5rem_minmax(0,1fr)_auto]">
      <span className="self-start pt-0.5 text-[13px] font-semibold text-ink-2 tabular-nums tab:self-center tab:pt-0">
        {card.time ?? ""}
      </span>
      <div className="min-w-0">
        <h4 className="font-semibold">
          <Link href={itemHref(view, card)} scroll={false} className="otie-hit hover:underline">
            {card.title}
          </Link>
        </h4>
        {card.pick ? (
          <p className="mt-0.5 inline-flex max-w-full items-center gap-1.5 text-[13px] text-ink-2 wrap-anywhere">
            <MemberAvatar name={card.pick.name} colour={card.pick.colour} size="sm" />
            {card.pick.name}&rsquo;s pick
          </p>
        ) : null}
      </div>
      <div className="col-start-2 tab:col-start-3 tab:row-start-1">
        <Status card={card} />
      </div>
    </article>
  );
}

const rows = "border-t border-line py-3.5 first:border-t-0 first:pt-1 last:pb-0";

export function TripBoard({ view }: { view: TripView }) {
  const empty = view.bookings.length === 0 && view.days.length === 0 && view.undated.length === 0;
  const budget = view.budget;
  return (
    <div className="otie-page flex flex-col gap-6">
      <div className="otie-cols otie-in">
        <div className="otie-stack">
          {empty ? (
            <Card>
              <EmptyState title="Nothing on this trip yet.">
                Forward a flight or hotel confirmation to Otie, or tell Otie the plan in chat, and
                it shows up here.
              </EmptyState>
            </Card>
          ) : null}
          {view.bookings.length > 0 ? (
            <Card id="bookings" title="Flights and stay">
              <ul>
                {view.bookings.map((b) => (
                  <li key={b.id} className={rows}>
                    <Booking view={view} card={b} />
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          {view.days.length > 0 || view.undated.length > 0 ? (
            <Card id="days" title="Day by day">
              <div className="flex flex-col gap-5">
                {[
                  ...view.days,
                  ...(view.undated.length
                    ? [{ day: "", label: "Any day", items: view.undated }]
                    : []),
                ].map((d) => (
                  <section key={d.day || "any"} aria-labelledby={`d-${d.day || "any"}`}>
                    <h3
                      id={`d-${d.day || "any"}`}
                      className="mb-1 font-serif text-[22px] leading-tight font-normal"
                    >
                      {d.label}
                    </h3>
                    <ul>
                      {d.items.map((i) => (
                        <li key={i.id} className={rows}>
                          <DayItem view={view} card={i} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
        <div className="otie-stack">
          {budget ? (
            <Card id="budget" title="Budget">
              <p className="flex items-baseline justify-between gap-3">
                <span className="font-serif text-[34px] leading-none">{budget.booked}</span>
                <span className="text-[13px] text-muted">of {budget.planned} planned</span>
              </p>
              <BudgetMeter budget={budget} className="mt-3" />
              <p className="mt-3 text-[13px] text-muted">
                Booked so far.
                {view.notBooked > 0
                  ? ` ${view.notBooked} priced ${view.notBooked === 1 ? "thing isn’t" : "things aren’t"} booked yet.`
                  : ""}
                {budget.other > 0 ? ` Prices in another currency aren’t counted.` : ""}
              </p>
            </Card>
          ) : null}
          {view.travellers.length > 0 ? (
            <Card id="picks" title="One pick each">
              <ul className="flex flex-col gap-3">
                {view.picks.map(({ person, item }) => (
                  <li key={person.id} className="flex items-center gap-3">
                    <MemberAvatar name={person.name} colour={person.colour} />
                    <span className="min-w-0 text-[14px]">
                      <b className="block font-semibold">{person.name}</b>
                      {item ? (
                        <span className="text-ink-2">{item.title}</span>
                      ) : (
                        <span className="text-muted">No pick yet</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-[13px] text-muted">
                Tell Otie your pick in chat, like &ldquo;my pick is the funicular&rdquo;.
              </p>
            </Card>
          ) : null}
          {view.parent ? (
            <Card id="booking" title="Booking">
              <p className="text-[14px] text-ink-2">{NO_BOOKING}</p>
            </Card>
          ) : null}
        </div>
      </div>
      <p className="text-[13px] text-muted">
        Everyone in your family can open this page. Booking references show only to parents and
        whoever forwarded them.
      </p>
    </div>
  );
}
