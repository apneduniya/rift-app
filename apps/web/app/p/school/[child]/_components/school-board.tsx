import type { ChatStyle } from "@rift/db";
import {
  CalendarDays,
  ExternalLink,
  Landmark,
  Mail,
  MessageCircle,
  RefreshCw,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { portalCheckHint, type SchoolCard, type SchoolView } from "@/lib/school";
import { say } from "../../../../_components/otie";
import {
  Banner,
  ButtonLink,
  buttonClass,
  Card,
  EmptyState,
  StatusChip,
} from "../../../../_components/ui";
import { refreshSchoolPage } from "../actions";

/**
 * The School page body in the approved Otie UI (prototype `COMP.school`, MVP scope Flow E5): the
 * login-check and "couldn't read" banners, filter counts, then Due and late (with work a source
 * marked done), Tests, Grades and Forms on the left, School dates and notices and Sources on the
 * right. Every item names its source and when it was last checked. Server-rendered; Refresh and
 * the filters work without JavaScript.
 */
type Filter = "all" | "due" | "late" | "test" | "grade" | "form";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "due", label: "Due" },
  { id: "late", label: "Late" },
  { id: "test", label: "Tests" },
  { id: "grade", label: "Grades" },
  { id: "form", label: "Forms" },
];

/** Which filter shows a section (`all` shows every section). */
const SECTION_FILTER: Record<keyof SchoolView["sections"], Filter | null> = {
  late: "late",
  dueThisWeek: "due",
  done: null,
  tests: "test",
  grades: "grade",
  forms: "form",
  announcements: null,
};

const CHIP: Record<
  SchoolCard["badge"],
  { label: string; tone: "ok" | "muted" | "warn" | "bad" | "sky" | "line" }
> = {
  Due: { label: "Due", tone: "sky" },
  Late: { label: "Late", tone: "bad" },
  Done: { label: "Done", tone: "ok" },
  Test: { label: "Test", tone: "muted" },
  Grade: { label: "Grade", tone: "muted" },
  Form: { label: "Form", tone: "warn" },
  Notice: { label: "News", tone: "line" },
  Date: { label: "Date", tone: "line" },
};

const SOURCE_ICON: Record<SchoolCard["sources"][number]["kind"], LucideIcon> = {
  calendar: CalendarDays,
  mail: Mail,
  chat: MessageCircle,
  portal: Landmark,
};

const cap = (t: string) => (t[0]?.toUpperCase() ?? "") + t.slice(1);

function counts(view: SchoolView): Record<Filter, number> {
  const s = view.sections;
  return {
    all: Object.values(s).reduce((n, cards) => n + cards.length, 0),
    due: s.dueThisWeek.length,
    late: s.late.length,
    test: s.tests.length,
    grade: s.grades.length,
    form: s.forms.length,
  };
}

/** The page head's words (prototype `PAGES.school.head`): title, sub, actions and Otie's line. */
export function schoolHead(
  view: SchoolView,
  style: ChatStyle | null,
): { eyebrow: string; title: string; sub: ReactNode; actions: ReactNode; line: string } {
  const { child } = view;
  const due = view.sections.dueThisWeek.length;
  const late = view.sections.late.length;
  const waiting = view.portals.find((x) => x.needsCheck);
  const names = view.sources.map((x) => x.name);
  const line = waiting
    ? say(style, {
        direct: `${waiting.label} needs a login check.`,
        warm: `${waiting.label} is waiting for a login check, so this page shows its last read.`,
        playful: `${waiting.label} wants a login check first.`,
      })
    : say(style, {
        direct: `${due} due, ${late} late.`,
        warm: `${view.me ? "You have" : `${child.name} has`} ${due} due this week${late ? ` and ${late} late` : ""}.`,
        playful: `${due} due${late ? `, ${late} late` : ""}. Could be worse.`,
      });
  return {
    eyebrow: view.me ? "School" : `School · ${child.name}`,
    title: view.me
      ? "Your school week"
      : `${child.name}${child.schoolLevel ? `, ${child.schoolLevel}` : ""}`,
    sub: (
      <span role="status">
        {cap(view.updated)}
        {view.refreshing ? " · refreshing" : ""}
        {names.length > 0 ? ` · ${names.join(", ")}` : ""}
      </span>
    ),
    actions: (
      <>
        {view.tabs.length > 1 && (
          <nav
            aria-label="Child"
            className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-control bg-mist p-[3px]"
          >
            {view.tabs.map((t) => (
              <Link
                key={t.key}
                href={`/p/school/${t.key}`}
                aria-current={t.current ? "page" : undefined}
                className="flex min-h-11 items-center rounded-[9px] px-[13px] text-[14px] font-semibold whitespace-nowrap text-ink-2 hover:text-ink aria-[current=page]:bg-white aria-[current=page]:text-ink aria-[current=page]:shadow-[0_1px_2px_rgb(0_0_0/0.08)]"
              >
                {t.name}
              </Link>
            ))}
          </nav>
        )}
        <form action={refreshSchoolPage}>
          <button type="submit" className={buttonClass.small}>
            <RefreshCw aria-hidden className="size-4" strokeWidth={1.8} />
            Refresh
          </button>
        </form>
      </>
    ),
    line,
  };
}

export function SchoolBoard({ view, show }: { view: SchoolView; show: string }) {
  const n = counts(view);
  const filters = FILTERS.filter((f) => f.id === "all" || n[f.id] > 0);
  const current: Filter = filters.some((f) => f.id === show) ? (show as Filter) : "all";
  const shown = (key: keyof SchoolView["sections"]) =>
    current === "all" || SECTION_FILTER[key] === current ? view.sections[key] : [];
  const dueAndLate = [...shown("late"), ...shown("dueThisWeek"), ...shown("done")];
  const base = `/p/school/${view.child.key}`;
  const section = (id: string, title: string, cards: SchoolCard[]) =>
    cards.length > 0 ? (
      <Card key={id} id={`s-${id}`} title={title}>
        <ul>
          {cards.map((c) => (
            <li
              key={c.id}
              className="border-t border-line py-3.5 first:border-t-0 first:pt-1 last:pb-0"
            >
              <Item card={c} parent={view.parent} />
            </li>
          ))}
        </ul>
      </Card>
    ) : null;
  const main = [
    section("due", "Due and late", dueAndLate),
    section("tests", "Tests", shown("tests")),
    section("grades", "Grades", shown("grades")),
    section("forms", "Forms to sign", shown("forms")),
  ].filter(Boolean);
  const sourceNames = view.sources.map((x) => x.name).join(", ");

  return (
    <div className="otie-page flex flex-col gap-6">
      {view.portals
        .filter((x) => x.needsCheck)
        .map((x) => (
          <Banner
            key={x.label}
            title={`${x.label} is waiting for a login check`}
            action={
              x.checkId ? (
                <ButtonLink href={`/vault/check/${x.checkId}`} variant="smallDark">
                  Do the check
                </ButtonLink>
              ) : undefined
            }
          >
            {view.parent ? portalCheckHint(x, true) : "A parent does the check on their phone."}{" "}
            Until then this page shows the last read{x.lastRead ? ` (${x.lastRead})` : ""}.
          </Banner>
        ))}

      {view.notUpdated.length > 0 && (
        <Banner tone="bad" title={`Couldn’t read ${view.notUpdated.join(", ")} just now`}>
          This page shows its last good read until it works again.
        </Banner>
      )}

      {!view.empty && (
        <nav aria-label="Show" className="otie-in flex flex-wrap gap-2">
          {filters.map((f) => (
            <Link
              key={f.id}
              href={f.id === "all" ? base : `${base}?show=${f.id}`}
              scroll={false}
              aria-current={f.id === current ? "true" : undefined}
              className="min-w-[92px] rounded-control border border-line bg-white px-3.5 py-2.5 transition-colors hover:border-line-strong aria-[current=true]:border-sky aria-[current=true]:bg-sky-sel"
            >
              <b className="block font-serif text-[30px] leading-none font-normal tabular-nums">
                {n[f.id]}
              </b>
              <span className="text-[13px] font-semibold text-ink-2">{f.label}</span>
            </Link>
          ))}
        </nav>
      )}

      <div className="otie-cols otie-in">
        <div className="otie-stack">
          {view.empty ? (
            <Card>
              <EmptyState title="Nothing here yet.">
                Otie fills this page from the school calendar links you add in Family and access,
                school emails in a parent&rsquo;s connected Gmail or Outlook, school portals with a
                login in the Vault, and photos or PDFs of school notices you send Otie in chat.
              </EmptyState>
            </Card>
          ) : main.length > 0 ? (
            main
          ) : (
            <Card>
              {/* Ported wording (integration doc §6.1, #26): reads daily, no "tells you". */}
              <EmptyState title="Nothing due.">
                Otie reads {sourceNames || "the school sources"} every day. New things show up here.
              </EmptyState>
            </Card>
          )}
        </div>
        <div className="otie-stack">
          {section("news", "School dates and notices", shown("announcements"))}
          <Sources view={view} />
        </div>
      </div>

      <p className="text-[13px] text-muted">
        Only your family can open this page.{view.parent ? " Each child sees only their own." : ""}{" "}
        Otie only reads school sources. It never signs or submits anything.
      </p>
    </div>
  );
}

function Sources({ view }: { view: SchoolView }) {
  return (
    <Card id="sources" title="Sources">
      {view.sources.length === 0 ? (
        <p className="text-[14px] text-ink-2">
          No school sources yet. Parents add calendar links in Family and access and school logins
          in the Vault.
        </p>
      ) : (
        <ul>
          {view.sources.map((x) => (
            <li
              key={x.name}
              className="flex items-center gap-2.5 border-t border-line py-2.5 text-[14px] first:border-t-0 first:pt-0.5"
            >
              <span
                aria-hidden
                className={`size-2 shrink-0 rounded-full ${x.state === "ok" ? "bg-[#2baa6a]" : x.state === "stale" ? "bg-[#e08a2e]" : "bg-member-none"}`}
              />
              <b className="min-w-[5rem] flex-1 font-semibold wrap-anywhere">{x.name}</b>
              <span
                className={`min-w-0 text-right text-[13px] ${x.state === "stale" ? "text-warn" : "text-muted"}`}
              >
                {x.when}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Item({ card, parent }: { card: SchoolCard; parent: boolean }) {
  const chip = CHIP[card.badge];
  const right =
    card.badge === "Grade" && card.grade ? (
      <span className="font-serif text-[28px] leading-none whitespace-nowrap">{card.grade}</span>
    ) : card.badge === "Form" && card.signIn ? (
      // Ported wording (§6.1, C16): no "Sign in Parents Gateway ↗" link; it's an app.
      <StatusChip tone="warn">
        {parent ? `Sign it in ${card.signIn}` : "A parent signs this"}
      </StatusChip>
    ) : (
      <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
    );
  return (
    <article className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1">
      <h3 className="col-start-1 min-w-0 font-semibold">
        {card.title}
        {card.isNew && (
          <>
            {" "}
            <span className="ml-1 inline-block rounded-full bg-sky-ink px-[7px] py-0.5 align-[2px] text-[11px] leading-tight font-bold tracking-[0.04em] text-white uppercase">
              New
            </span>
          </>
        )}
      </h3>
      <div
        className={`flex items-center gap-2 ${card.badge === "Form" && card.signIn ? "order-last col-span-2 col-start-1 tab:col-span-1 tab:col-start-2 tab:row-span-2 tab:row-start-1" : "row-span-2"}`}
      >
        {right}
      </div>
      <p className="col-start-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
        {card.when && <span>{card.when}</span>}
        {card.subject && <span>{card.subject}</span>}
        {card.grade && card.badge !== "Grade" && <span>{card.grade}</span>}
        {card.sign && <span className="text-warn">{card.sign}</span>}
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
          <span className="sr-only">Source: </span>
          {card.sources.map((s, i) => {
            const Icon = SOURCE_ICON[s.kind];
            return (
              <span key={s.label} className="inline-flex items-center gap-1">
                {i > 0 ? <span aria-hidden>·</span> : null}
                <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.8} />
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
            );
          })}
        </span>
        <span>
          {card.checked}
          {card.stale ? " · not updated" : ""}
        </span>
      </p>
    </article>
  );
}
