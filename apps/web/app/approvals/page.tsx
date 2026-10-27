import { CalendarDays, CircleCheck, CreditCard, Send, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { type ApprovalView, listApprovals, userTimeZone } from "@/lib/activity";
import { cardParts, yesLabel } from "@/lib/approval-card";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { portalActionsEnabled } from "@/lib/portal-actions";
import { loadShell } from "@/lib/shell";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../_components/app-shell";
import { say } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import { TabLinks } from "../_components/tabs";
import { buttonClass, Card, EmptyState, Notice, Skeleton, StatusChip } from "../_components/ui";
import { AnswerButtons } from "./answer-buttons";

export const metadata: Metadata = { title: "Approvals" };

/**
 * Approvals (MVP scope Part 6 C, Flow E3 step 2) in the approved Otie UI: every action waiting
 * for the person's yes, showing exactly what will happen (the card their chat shows, split into
 * labelled rows and the exact text), with No and Yes, and the history as a second tab
 * (`?tab=history`). `?focus=<id>` rings one card (Home's "Details" links there, with `#ap-<id>`
 * so the browser scrolls to it). Answering here and in chat is the same request: the first
 * answer wins, the action runs at most once (ADR-0010 §4, as built 2026-10-18). Access as before:
 * every member with their own cards (D7 is open).
 */
export default function ApprovalsPage({ searchParams }: PageProps<"/approvals">) {
  return (
    <Suspense fallback={<ApprovalsLoading />}>
      <Approvals searchParams={searchParams} />
    </Suspense>
  );
}

function ApprovalsLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-2/3" />
      <Skeleton className="mt-12 h-10 w-56" />
      <Skeleton className="mt-6 h-64 w-full max-w-[880px] rounded-card" />
    </div>
  );
}

const STATE: Record<ApprovalView["state"], { label: string; tone: "ok" | "muted" | "warn" }> = {
  executed: { label: "Done", tone: "ok" },
  approved: { label: "In progress", tone: "muted" },
  declined: { label: "You said no", tone: "muted" },
  expired: { label: "Expired", tone: "muted" },
  failed: { label: "Didn't work", tone: "warn" },
  pending: { label: "Waiting", tone: "warn" },
};

const VIA: Record<string, string> = {
  chat: "in your chat",
  card: "in your chat",
  portal: "here",
};

function KindIcon({ capability }: { capability: string }) {
  const Icon = capability.startsWith("email")
    ? Send
    : capability.startsWith("calendar")
      ? CalendarDays
      : capability === "booking.create" || capability === "payment"
        ? CreditCard
        : CircleCheck;
  return <Icon aria-hidden className="size-5" strokeWidth={1.8} />;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Approvals({
  searchParams,
}: {
  searchParams: PageProps<"/approvals">["searchParams"];
}) {
  const p = await requireMember();
  const now = new Date();
  const [{ pending, history }, timeZone, shell, q] = await Promise.all([
    listApprovals(db(), p.userId, now),
    userTimeZone(db(), p.userId),
    loadShell(db(), p, now),
    searchParams,
  ]);
  const focus = one(q["focus"]) ?? null;
  // A focused card opens the tab it is in.
  const tab =
    one(q["tab"]) === "history" || (focus && history.some((a) => a.id === focus))
      ? "history"
      : "waiting";
  const canAnswer = portalActionsEnabled();
  const n = pending.length;
  const style = p.member?.style;
  return (
    <AppShell shell={shell} current="approvals">
      <PageHead
        title="Waiting for your yes"
        // Ported wording (§6.1, #3): what Otie asks before, as built (no "accepts", no payments).
        sub="Otie asks before it sends mail outside the family, invites people or books. The same request is in your WhatsApp chat."
        pose={n ? "phone" : "celebrate"}
        line={
          n
            ? say(style, {
                direct: `${n} ${n === 1 ? "thing" : "things"} waiting.`,
                warm: `${n === 1 ? "One thing is" : `${n} things are`} waiting for you. Take your time.`,
                playful: `${n} ${n === 1 ? "thing" : "things"} waiting. Your call.`,
              })
            : say(style, {
                direct: "Nothing waiting.",
                warm: "Nothing is waiting for you.",
                playful: "All clear. Nice.",
              })
        }
      />
      <div className="otie-page otie-in">
        <div className="mb-5.5 border-b border-line pb-2">
          <TabLinks
            label="Approvals"
            current={tab}
            tabs={[
              { id: "waiting", href: "/approvals", label: "Waiting", count: n },
              {
                id: "history",
                href: "/approvals?tab=history",
                label: "History",
                count: history.length,
              },
            ]}
          />
        </div>

        {tab === "waiting" ? (
          <div className="grid max-w-[880px] grid-cols-1 gap-6">
            {!canAnswer && n > 0 && (
              <Notice tone="info">Answer these in your WhatsApp chat with Otie for now.</Notice>
            )}
            {n === 0 ? (
              <Card>
                <EmptyState
                  title="Nothing is waiting for your yes."
                  action={
                    <Link href="/home" className={buttonClass.small}>
                      Back to Home
                    </Link>
                  }
                >
                  When Otie needs one, it asks here and in your chat.
                </EmptyState>
              </Card>
            ) : (
              <ul className="grid grid-cols-1 gap-6" aria-label="Waiting for your yes">
                {pending.map((a) => (
                  <li key={a.id}>
                    <ApprovalCard
                      a={a}
                      focused={a.id === focus}
                      canAnswer={canAnswer}
                      when={formatWhen(a.createdAt, timeZone, now)}
                      until={formatWhen(a.expiresAt, timeZone, now)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : history.length === 0 ? (
          <p className="text-ink-2">Answered requests show here.</p>
        ) : (
          <ul className="max-w-[880px]" aria-label="History">
            {history.map((a) => {
              const s = STATE[a.state];
              const parts = cardParts(a.card, a.capability);
              return (
                <li
                  key={a.id}
                  id={`ap-${a.id}`}
                  className={`grid scroll-mt-6 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-line py-3.5 first:border-t-0 tab:grid-cols-[120px_minmax(0,1fr)_auto] ${a.id === focus ? "rounded-control bg-sky-sel px-3" : ""}`}
                >
                  <span className="col-span-full text-[12px] text-muted tab:col-span-1 tab:text-[13px]">
                    {formatWhen(a.decidedAt ?? a.createdAt, timeZone, now)}
                  </span>
                  <span className="min-w-0">
                    <b className="block truncate font-semibold">{parts.title}</b>
                    <span className="block text-[13px] text-muted">
                      {a.decidedAt
                        ? `${a.state === "declined" ? "Declined" : "Approved"} by you ${VIA[a.decidedVia ?? "chat"] ?? ""}`
                        : parts.label}
                    </span>
                  </span>
                  <StatusChip tone={s.tone}>{s.label}</StatusChip>
                </li>
              );
            })}
          </ul>
        )}

        <p className="mt-8 flex max-w-[880px] items-start gap-2 text-[14px] leading-relaxed text-muted">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          Otie does exactly what the request shows, once. If anything changes before you answer, it
          asks again.
        </p>
      </div>
    </AppShell>
  );
}

/** One card (prototype `.ap`): kind, title, rows, the exact text, and No / Yes. */
function ApprovalCard({
  a,
  focused,
  canAnswer,
  when,
  until,
}: {
  a: ApprovalView;
  focused: boolean;
  canAnswer: boolean;
  when: string;
  until: string;
}) {
  const parts = cardParts(a.card, a.capability);
  return (
    <article
      id={`ap-${a.id}`}
      aria-labelledby={`apt-${a.id}`}
      className={`scroll-mt-6 rounded-card border border-line bg-white px-4 py-4.5 shadow-card tab:px-5.5 tab:py-5 ${focused ? "ring-3 ring-sky" : ""}`}
    >
      <header className="flex items-start gap-3.5">
        <span className="grid size-11 flex-none place-items-center rounded-control bg-[#efede8] text-ink-2">
          <KindIcon capability={a.capability} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="mb-1 text-[13px] font-semibold text-muted">{parts.label}</p>
          <h2
            id={`apt-${a.id}`}
            className="font-serif text-[26px] leading-[1.05] font-normal tracking-[-0.015em] wrap-anywhere tab:text-[30px]"
          >
            {parts.title}
          </h2>
        </div>
        <span className="ml-auto text-[13px] whitespace-nowrap text-muted">{when}</span>
      </header>
      {parts.rows.length > 0 && (
        <dl className="mt-4.5 grid grid-cols-1 gap-x-4 gap-y-0.5 border-t border-[#eeece7] pt-4 tab:grid-cols-[120px_minmax(0,1fr)] tab:gap-y-2">
          {parts.rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-[14px] text-muted">{k}</dt>
              <dd className="mb-2 text-[15px] font-semibold wrap-anywhere tab:mb-0">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {parts.quote && (
        <blockquote
          aria-label="Exact text"
          className="mt-3.5 rounded-control border-l-3 border-line bg-[#f7f5f1] px-4 py-3.5 text-[15px] leading-normal whitespace-pre-line"
        >
          {parts.quote}
        </blockquote>
      )}
      <footer className="mt-4.5 flex flex-wrap items-start gap-2.5">
        <span className="min-w-[160px] flex-1 pt-3 text-[13px] text-muted">
          Also in your WhatsApp chat. A yes in either place counts once. Open until {until}.
        </span>
        {canAnswer ? (
          <AnswerButtons id={a.id} yesLabel={yesLabel(a.capability)} layout="inline" />
        ) : null}
      </footer>
    </article>
  );
}
