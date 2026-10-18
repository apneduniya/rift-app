import { AlertTriangle, ExternalLink, RefreshCw } from "lucide-react";
import Link from "next/link";
import { portalCheckHint, type SchoolCard, type SchoolView } from "@/lib/school";
import { buttonClass, MemberAvatar, Notice, StatusChip } from "../../../../_components/ui";
import { refreshSchoolPage } from "../actions";

/**
 * The School page body (the demo's Education screen, MVP scope Flow E5): the child, "updated"
 * and Refresh, then late work first, due this week, tests, forms to sign, grades and school
 * dates. Every item names its source and when it was last checked. Mobile-first, one column;
 * server-rendered, Refresh works without JavaScript.
 */
const SECTIONS: Array<{ key: keyof SchoolView["sections"]; title: string; empty?: string }> = [
  { key: "late", title: "Late" },
  { key: "dueThisWeek", title: "Due this week", empty: "Nothing due this week." },
  { key: "tests", title: "Tests" },
  { key: "forms", title: "Forms to sign" },
  { key: "grades", title: "Grades" },
  { key: "announcements", title: "School dates and notices" },
];

const tone = (badge: SchoolCard["badge"]): "ok" | "muted" | "warn" =>
  badge === "Late" || badge === "Form" ? "warn" : badge === "Done" ? "ok" : "muted";

export function SchoolBoard({ view }: { view: SchoolView }) {
  const { child } = view;
  return (
    <>
      <div className="flex items-center gap-3">
        <MemberAvatar name={child.name} colour={child.colour} size="lg" />
        <div className="min-w-0">
          <p className="text-[13px] font-semibold tracking-wide text-accent uppercase">School</p>
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight text-ink">
            {child.name}
            {child.schoolLevel ? (
              <span className="font-normal text-muted">, {child.schoolLevel}</span>
            ) : null}
          </h1>
        </div>
      </div>

      {view.tabs.length > 1 && (
        <nav aria-label="Children" className="mt-5 flex flex-wrap gap-2">
          {view.tabs.map((t) => (
            <Link
              key={t.key}
              href={`/p/school/${t.key}`}
              aria-current={t.current ? "page" : undefined}
              className={`inline-flex min-h-10 items-center rounded-full border px-4 text-[15px] font-medium ${t.current ? "border-ink bg-ink text-white" : "border-line-strong bg-white text-ink hover:bg-subtle"}`}
            >
              {t.name}
            </Link>
          ))}
        </nav>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px] text-muted">
        <span role="status">
          {view.updated[0]?.toUpperCase()}
          {view.updated.slice(1)}
          {view.refreshing ? " · refreshing" : ""}
        </span>
        <form action={refreshSchoolPage}>
          <button type="submit" className={buttonClass.small}>
            <RefreshCw aria-hidden className="size-4" />
            Refresh
          </button>
        </form>
      </div>

      {view.notUpdated.length > 0 && (
        <Notice className="mt-5">
          Couldn&rsquo;t read {view.notUpdated.join(", ")} just now. This page shows its last good
          read until it works again.
        </Notice>
      )}

      {view.portals
        .filter((x) => x.needsCheck)
        .map((x) => (
          <Notice key={x.label} className="mt-5">
            {x.label} needs a login check before Otie can read it again.{" "}
            {portalCheckHint(x, view.parent)}
            {x.checkId && (
              <>
                {" "}
                <Link href={`/vault/check/${x.checkId}`} className="font-medium underline">
                  Do it now
                </Link>
              </>
            )}{" "}
            This page shows the last read{x.lastRead ? ` (${x.lastRead})` : ""}.
          </Notice>
        ))}

      {view.empty ? (
        <Notice tone="info" className="mt-6">
          Nothing here yet. Otie fills this page from the school calendar links you add in Family
          settings, school emails in a parent&rsquo;s connected Gmail or Outlook, and photos or PDFs
          of school notices you send Otie in chat.
        </Notice>
      ) : (
        SECTIONS.map((s) => {
          const cards = view.sections[s.key];
          if (cards.length === 0 && !s.empty) return null;
          return (
            <section key={s.key} aria-labelledby={`s-${s.key}`} className="mt-8">
              <h2
                id={`s-${s.key}`}
                className={`text-[13px] font-semibold tracking-wide uppercase ${s.key === "late" ? "text-warn" : "text-muted"}`}
              >
                {s.title}
              </h2>
              {cards.length === 0 ? (
                <p className="mt-2 text-[15px] text-muted">{s.empty}</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {cards.map((c) => (
                    <li key={c.id}>
                      <Item card={c} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}

      <p className="mt-10 text-[14px] text-muted">
        Only your family can open this page. {view.parent ? "Each child sees only their own." : ""}{" "}
        Otie reads school calendars and mail without a portal login; it never signs or submits
        anything.
      </p>
    </>
  );
}

function Item({ card }: { card: SchoolCard }) {
  return (
    <article
      className={`rounded-2xl border bg-white px-4 py-3 shadow-[0_1px_2px_rgb(0_0_0/0.03)] ${card.badge === "Late" ? "border-warn/40" : "border-line"}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-ink">{card.title}</h3>
          <p className="text-[15px] text-muted">
            {[card.subject, card.when, card.grade].filter(Boolean).join(" · ")}
          </p>
          {card.sign && (
            <p className="mt-1 flex items-center gap-1.5 text-[15px] text-warn">
              <AlertTriangle aria-hidden className="size-4 shrink-0" />
              {card.sign}
            </p>
          )}
        </div>
        <StatusChip tone={tone(card.badge)}>{card.badge}</StatusChip>
      </div>
      <p className="mt-2 text-[13px] text-muted">
        Source:{" "}
        {card.sources.map((s, n) => (
          <span key={s.label}>
            {n > 0 ? ", " : ""}
            {s.link ? (
              <a
                href={s.link}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 underline underline-offset-2"
              >
                {s.label}
                <ExternalLink aria-hidden className="size-3" />
              </a>
            ) : (
              s.label
            )}
          </span>
        ))}{" "}
        · {card.checked}
        {card.stale ? " · not updated" : ""}
      </p>
    </article>
  );
}
