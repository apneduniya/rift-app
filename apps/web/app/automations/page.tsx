import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { userTimeZone } from "@/lib/activity";
import {
  type Automation,
  fixTarget,
  listAutomations,
  needsYou,
  outcomeLabel,
  type Suggestion,
} from "@/lib/automations";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { loadShell } from "@/lib/shell";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../_components/app-shell";
import { ConfirmDialog } from "../_components/confirm-dialog";
import { Drawer } from "../_components/drawer";
import { say } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import { ButtonLink, buttonClass, Card, EmptyState, Skeleton } from "../_components/ui";
import { addSuggestion, removeAutomationForm } from "./actions";
import { AutomationRow, EditSchedule } from "./automation-row";

export const metadata: Metadata = { title: "Automations" };

/**
 * Automations (MVP scope Part 6 C; integration doc §4.8, WP8) in the approved UI: the scheduled
 * jobs that run on the person's AI plan, each with on/off, schedule and last run, and "Fix it"
 * when a run didn't work and the fix is certain. Add from suggestions (the routine templates);
 * edit the time in the `?edit=<id>` drawer; remove with a confirm. They only read and report to
 * the person (v1 templates), so they start on.
 *
 * Not built, so not shown (§5 C12): free-text automations in the portal, weekdays, monthly or
 * "when mail arrives", and several recipients. Free text goes through the chat. No Undo (C4).
 */
export default function AutomationsPage(props: PageProps<"/automations">) {
  return (
    <Suspense fallback={<AutomationsLoading />}>
      <Automations {...props} />
    </Suspense>
  );
}

function AutomationsLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-2/3" />
      <Skeleton className="mt-12 h-72 w-full rounded-card" />
    </div>
  );
}

const plural = (n: number, w: string) => `${n} ${n === 1 ? w : `${w}s`}`;
const CHAT_HINT =
  "Want something else? Describe it to Otie in your chat, like “every Friday at 4pm, tell me what’s due next week”.";

async function Automations({ searchParams }: PageProps<"/automations">) {
  const p = await requireMember();
  const now = new Date();
  const [{ automations, suggestions }, timeZone, state, shell, sp] = await Promise.all([
    listAutomations(db(), p.userId),
    userTimeZone(db(), p.userId),
    needsYou(db(), p.userId),
    loadShell(db(), p, now),
    searchParams,
  ]);
  const rows = automations.map((a) => {
    const outcome = a.lastRun?.outcome ?? null;
    const failed = outcome === "blocked" || outcome === "failed" || outcome === "interrupted";
    return {
      a,
      problem: failed
        ? outcome === "blocked" && a.lastRun?.reason
          ? a.lastRun.reason
          : outcomeLabel(outcome)
        : null,
      fix: failed ? fixTarget(outcome, state) : null,
      lastRun: a.lastRun
        ? `Last run ${formatWhen(a.lastRun.at, timeZone, now)} · ${outcomeLabel(outcome)}`
        : null,
    };
  });
  const bad = rows.filter((r) => r.a.on && r.problem).length;
  const style = p.member?.style;

  return (
    <AppShell shell={shell} current="automations">
      <PageHead
        title="Automations"
        sub="Jobs Otie runs for you on your AI plan. They only read and tell you; anything that reaches other people still asks first."
        actions={
          suggestions.length > 0 ? (
            <ButtonLink href="/automations?add=1" scroll={false} variant="smallDark">
              <Plus aria-hidden className="size-4" />
              Add an automation
            </ButtonLink>
          ) : undefined
        }
        pose="think"
        line={
          bad
            ? say(style, {
                direct: `${plural(bad, "job")} need a look.`,
                warm: `${bad === 1 ? "One job needs" : `${bad} jobs need`} a look. The rest ran fine.`,
                playful: `${plural(bad, "job")} tripped up. Easy fix.`,
              })
            : rows.length === 0
              ? say(style, {
                  direct: "Nothing set up yet.",
                  warm: "Nothing running for you yet. Add one and I'll take it from there.",
                  playful: "Nothing on my to-do list yet.",
                })
              : rows.every((r) => !r.lastRun)
                ? say(style, {
                    direct: "Nothing has run yet.",
                    warm: "Nothing has run yet. I'll tell you when it does.",
                    playful: "Warming up. Nothing has run yet.",
                  })
                : say(style, {
                    direct: "All running.",
                    warm: "Everything ran on time.",
                    playful: "All humming along.",
                  })
        }
      />
      <div className="otie-page">
        <div className="otie-stack otie-in">
          {rows.length === 0 ? (
            <Card>
              <EmptyState title="No automations yet.">
                Add one below. Otie runs it on your plan and tells you what it did.
              </EmptyState>
            </Card>
          ) : (
            <Card id="running" title="Running for you" flush>
              <ul>
                {rows.map(({ a, problem, fix, lastRun }) => (
                  <AutomationRow
                    key={a.id}
                    id={a.id}
                    name={a.name}
                    on={a.on}
                    schedule={a.schedule}
                    lastRun={lastRun}
                    problem={problem}
                    fix={fix}
                  />
                ))}
              </ul>
            </Card>
          )}

          {/* Suggested only with a reason from this family's mail and members; the rest are just
              there to add, under their own heading. */}
          {suggestions.some((s) => s.reason) ? (
            <Card id="suggested" title="Suggested for you">
              <SuggestionTiles suggestions={suggestions.filter((s) => s.reason)} />
            </Card>
          ) : null}
          {suggestions.some((s) => !s.reason) ? (
            <Card id="more" title="More you can add">
              <SuggestionTiles suggestions={suggestions.filter((s) => !s.reason)} />
            </Card>
          ) : null}
          <p className="text-[14px] text-muted">{CHAT_HINT}</p>
        </div>
      </div>
      <AutomationDrawer sp={sp} automations={automations} suggestions={suggestions} />
    </AppShell>
  );
}

function SuggestionTiles({ suggestions }: { suggestions: Suggestion[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
      {suggestions.map((s) => (
        <li
          key={s.slug}
          className="flex flex-col gap-1.5 rounded-[14px] border border-dashed border-[#c9c5be] bg-[#fbfaf8] p-4"
        >
          <b className="text-[15px]">{s.name}</b>
          <span className="text-[13px] text-muted">{s.schedule}</span>
          <span className="text-[13px] text-ink-2">{s.description}</span>
          {s.reason ? <span className="text-[13px] font-medium text-ok">{s.reason}</span> : null}
          <form action={addSuggestion} className="mt-1.5">
            <input type="hidden" name="slug" value={s.slug} />
            <button className={buttonClass.small} aria-label={`Add ${s.name}`}>
              <Plus aria-hidden className="size-4" />
              Add
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}

function AutomationDrawer({
  sp,
  automations,
  suggestions,
}: {
  sp: Record<string, string | string[] | undefined>;
  automations: Automation[];
  suggestions: Suggestion[];
}) {
  const close = "/automations";
  if (sp["add"])
    return (
      <Drawer
        eyebrow="Automations"
        title="Add an automation"
        sub="Start from a suggestion. Otie runs it on your AI plan."
        closeHref={close}
      >
        {suggestions.length > 0 ? (
          <SuggestionTiles suggestions={suggestions} />
        ) : (
          <p className="text-ink-2">You added all the suggestions.</p>
        )}
        <p className="mt-5 text-[14px] text-muted">{CHAT_HINT}</p>
      </Drawer>
    );
  const id = typeof sp["edit"] === "string" ? sp["edit"] : null;
  if (!id) return null;
  const a = automations.find((x) => x.id === id);
  if (!a)
    return (
      <Drawer title="Not found" closeHref={close}>
        <p className="text-ink-2">This automation was removed.</p>
      </Drawer>
    );
  return (
    <Drawer
      eyebrow="Automations"
      title="Edit automation"
      sub="Runs on your AI plan."
      closeHref={close}
      footer={
        <>
          {a.managed ? null : (
            <ConfirmDialog
              trigger="Remove"
              triggerClassName={`${buttonClass.small} min-h-11 text-danger!`}
              title={`Remove “${a.name}”?`}
              confirmLabel="Remove"
              danger
              action={removeAutomationForm}
              fields={{ id: a.id }}
            >
              <p>Otie stops running it. You can add it again from the suggestions.</p>
            </ConfirmDialog>
          )}
          <Link href={close} replace scroll={false} className={`${buttonClass.quiet} ml-auto`}>
            Cancel
          </Link>
        </>
      }
    >
      <section className="mb-6">
        <h3 className="text-[17px] font-semibold">{a.name}</h3>
        {a.description ? <p className="mt-1 text-ink-2">{a.description}</p> : null}
        <p className="mt-1 text-[13px] text-muted">{a.schedule}</p>
      </section>
      <EditSchedule id={a.id} at={a.at} day={a.day} />
      {a.managed ? (
        <p className="mt-5 text-[13px] text-muted">
          The daily summary can&rsquo;t be removed; turn it off instead. You can also reply
          &ldquo;less&rdquo; or &ldquo;stop summaries&rdquo; in your chat.
        </p>
      ) : null}
    </Drawer>
  );
}
