import Link from "next/link";
import type { TripCard, TripView } from "@/lib/trip";
import { Drawer } from "../../../../_components/drawer";
import { buttonClass, MemberAvatar, StatusChip } from "../../../../_components/ui";
import { NO_BOOKING } from "./trip-board";

/**
 * One booking or day item (`/p/trip/<id>?item=<item>`): when, status, reference (parents and
 * whoever forwarded it), price, free cancellation, whose pick and where it came from. No Book
 * button (C2): a parent sees what to do instead.
 */
export function TripItemDrawer({
  view,
  card,
  closeHref,
}: {
  view: TripView;
  card: TripCard | null;
  closeHref: string;
}) {
  const close = (
    <Link href={closeHref} scroll={false} replace className={buttonClass.quiet}>
      Close
    </Link>
  );
  if (!card)
    return (
      <Drawer title="Not on this trip" closeHref={closeHref} footer={close}>
        <p className="text-ink-2">This item was removed from the trip.</p>
      </Drawer>
    );
  const rows: Array<[string, string]> = [
    ["When", card.when ?? "No date yet"],
    ["Status", card.statusText],
    ...(card.detail ? ([["Details", card.detail]] as Array<[string, string]>) : []),
    ...(card.reference ? ([["Reference", card.reference]] as Array<[string, string]>) : []),
    ...(card.price ? ([["Price", card.price]] as Array<[string, string]>) : []),
    ...(card.cancelBy
      ? ([["Free cancellation until", card.cancelBy]] as Array<[string, string]>)
      : []),
    ["From", card.source],
  ];
  return (
    <Drawer
      title={card.title}
      eyebrow={`${view.title}${view.dates ? ` · ${view.dates}` : ""}`}
      closeHref={closeHref}
      footer={close}
    >
      <div className="flex flex-col gap-5">
        <StatusChip
          tone={card.status === "booked" ? "ok" : card.status === "cancelled" ? "bad" : "muted"}
        >
          {card.statusText}
        </StatusChip>
        <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[15px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd className="min-w-0 wrap-anywhere text-ink">{v}</dd>
            </div>
          ))}
        </dl>
        {card.pick ? (
          <p className="inline-flex items-center gap-2 text-[15px] text-ink-2">
            <MemberAvatar name={card.pick.name} colour={card.pick.colour} size="sm" />
            {card.pick.name}&rsquo;s pick
          </p>
        ) : null}
        {view.parent && card.status === "planned" ? (
          <p className="text-[14px] text-ink-2">{NO_BOOKING}</p>
        ) : null}
      </div>
    </Drawer>
  );
}
