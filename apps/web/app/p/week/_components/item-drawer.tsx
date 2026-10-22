import { CalendarDays, Sparkles } from "lucide-react";
import Link from "next/link";
import type { WeekCard, WeekView } from "@/lib/week";
import { Drawer } from "../../../_components/drawer";
import { Banner, buttonClass, MemberAvatar, Notice, StatusChip } from "../../../_components/ui";
import { COLOUR_NAME, tone } from "./colour";
import {
  AnswerButtons,
  HandoverButtons,
  HandoverProvider,
  HandoverStatus,
  OwnerPick,
} from "./handover";
import { MakePrivate } from "./make-private";

/**
 * One item (`/p/week?item=<id>`, prototype `#/p/week/:item`): owner and colour, "was Maya's",
 * where it came from, a clash, and the handover: an open ask ("Waiting for Arjun", or the
 * viewer's own answer when it waits for them), else "Ask someone to take it" for its owner or a
 * parent, and "Take it from Maya". There is no "Cancel the ask" (integration doc C14).
 *
 * A handed-over item is a "Family item" (ADR-0022 amendment, 2026-10-21): the family sees it in
 * full whatever its calendar shares. Whoever's calendar it is on can make it private again.
 */
export function ItemDrawer({
  week,
  card,
  closeHref,
  handovers,
}: {
  week: WeekView;
  card: WeekCard | null;
  closeHref: string;
  /** The portal can ask the toolhost (PORTAL_ACTION_KEY set). */
  handovers: boolean;
}) {
  const close = (
    <Link href={closeHref} scroll={false} replace className={buttonClass.quiet}>
      Close
    </Link>
  );
  if (!card)
    return (
      <Drawer title="Not on the calendar" closeHref={closeHref} footer={close}>
        <p className="text-ink-2">
          This item was removed, or it isn&rsquo;t in this week any more.
        </p>
      </Drawer>
    );

  const others = week.people.filter((p) => p.id !== card.owner.id && !p.me);
  const canAsk = handovers && !card.ask && card.canGive && others.length > 0;
  const canTake = handovers && !card.ask && card.canTake;
  const mine = card.ask?.mine ?? false;
  const footer = (
    <>
      {canAsk || canTake ? (
        <HandoverButtons card={card} people={week.people} canAsk={canAsk} />
      ) : null}
      {close}
    </>
  );

  const body = (
    <div className="grid gap-5">
      {card.familyItem ? (
        <div className="grid gap-2.5">
          <p className="flex flex-wrap items-center gap-2.5">
            <StatusChip tone="sky">Family item</StatusChip>
            <span className="text-[13px] text-muted">
              It was handed over, so the family sees it in full.
            </span>
          </p>
          {handovers && card.mine ? <MakePrivate card={card} /> : null}
        </div>
      ) : null}
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[14px]">
        <dt className="text-muted">Owner</dt>
        <dd className="min-w-0 font-semibold">
          <span className="flex flex-wrap items-center gap-2">
            <MemberAvatar name={card.owner.name} colour={card.owner.colour} size="sm" />
            {card.owner.name}
            {card.owner.colour ? (
              <span className="inline-flex min-h-[26px] items-center gap-1.5 rounded-[13px] border border-line bg-white px-2.5 text-[13px] text-ink-2">
                <span
                  aria-hidden
                  className={`size-2 rounded-full ${tone(card.owner.colour).fill}`}
                />
                {COLOUR_NAME[card.owner.colour] ?? card.owner.colour}
              </span>
            ) : null}
          </span>
          {card.was ? (
            <span className="mt-1.5 block text-[13px] font-normal text-muted">
              Was {card.was.name}&rsquo;s. This note goes after 24 hours.
            </span>
          ) : null}
        </dd>
        <dt className="text-muted">From</dt>
        <dd className="min-w-0 font-semibold">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-normal text-muted">
            <CalendarDays aria-hidden className="size-3.5" />
            {card.source} · {card.stale ? "not updated" : card.checked}
          </span>
          {card.otie ? (
            <span className="mt-1 flex items-center gap-1.5 text-[13px] font-normal text-sky-ink">
              <Sparkles aria-hidden className="size-3.5" />
              Otie added this, from {card.otie}.
            </span>
          ) : null}
        </dd>
        {card.location ? (
          <>
            <dt className="text-muted">Where</dt>
            <dd className="min-w-0 font-semibold">{card.location}</dd>
          </>
        ) : null}
        <dt className="text-muted">Shows on</dt>
        <dd className="min-w-0 font-semibold">
          Family Week, in the owner&rsquo;s colour
          {/* Ported wording (§6.1, #16): the colour reaches the calendar only for an event
              without guests, and only once someone owns it explicitly. */}
          <span className="mt-1 block text-[13px] font-normal text-muted">
            After a handover, Otie also sets the new owner&rsquo;s colour on the calendar event,
            unless it has guests.
          </span>
        </dd>
      </dl>

      {card.flag ? (
        <Banner tone="bad" title={card.flag.kind === "clash" ? "Clash" : "Pickup gap"}>
          {card.flag.detail}
          {card.flag.free.length > 0 &&
            ` ${card.flag.free.join(" and ")} ${card.flag.free.length > 1 ? "are" : "is"} free.`}
        </Banner>
      ) : null}

      {card.ask && mine ? (
        <div className="grid gap-3">
          <Banner
            tone="sky"
            title={
              card.ask.to.me
                ? `${card.ask.asker?.name ?? "Someone"} asked you to take it`
                : `${card.ask.to.name} would like to take it`
            }
          >
            {card.ask.to.me
              ? `Say yes and it’s yours, in your colour. Otie tells ${card.ask.asker?.name ?? "them"} in their chat.`
              : `Say yes and it’s ${card.ask.to.name}’s, in their colour. Otie tells ${card.ask.to.name} in their chat.`}
          </Banner>
          {handovers ? (
            <AnswerButtons handoverId={card.ask.id} take={!card.ask.to.me} />
          ) : (
            <Notice tone="info">Answer it in your WhatsApp chat with Otie.</Notice>
          )}
        </div>
      ) : card.ask ? (
        <Banner tone="sky" title={`Waiting for ${card.ask.waitingFor.name}`}>
          Otie asked in {card.ask.waitingFor.name}&rsquo;s own chat.
          {card.ask.to.id !== card.ask.waitingFor.id
            ? ` If they say yes, it’s ${card.ask.to.me ? "yours" : `${card.ask.to.name}’s`}.`
            : " If they say yes, it changes to their colour."}
        </Banner>
      ) : canAsk ? (
        <OwnerPick people={others} owned={card.owner.me} />
      ) : !handovers && (card.canGive || card.canTake) ? (
        <Notice tone="info">To hand this over, ask Otie in your WhatsApp chat.</Notice>
      ) : null}

      {canAsk || canTake ? <HandoverStatus /> : null}
    </div>
  );

  return (
    <HandoverProvider first={others[0]?.id ?? ""}>
      <Drawer
        eyebrow={card.allDay ? card.when : card.when.replace(/ to .*$/, "")}
        title={card.title}
        {...(card.busy ? { sub: "Busy-only calendar: what it is stays private." } : {})}
        closeHref={closeHref}
        footer={footer}
      >
        {body}
      </Drawer>
    </HandoverProvider>
  );
}
