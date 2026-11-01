import type { FamilyTask } from "@rift/db";
import { addDays, localDate } from "@rift/core";
import type { Metadata } from "next";
import { Suspense } from "react";
import { userTimeZone } from "@/lib/activity";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { loadShell } from "@/lib/shell";
import { DUTY_AREAS, loadTasks } from "@/lib/tasks";
import { AppShell } from "../_components/app-shell";
import { SetRow } from "../_components/controls";
import { say } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import { Card, EmptyState, Skeleton } from "../_components/ui";
import { AddTask, AlertsSwitch, DutySelect, TaskRow, type TaskView } from "./task-controls";

export const metadata: Metadata = { title: "Tasks" };

/**
 * Family tasks (ADR-0034): what the family has to do, from chat and from mail Otie read, with a
 * tick to mark each done; who handles bills, school, health, travel and home (parents set it);
 * and the person's own mail alerts switch. The database decides who sees which task: private
 * ones only their owner, the rest the family's parents, the assignee and whoever added it.
 */
export default function TasksPage(props: PageProps<"/tasks">) {
  return (
    <Suspense fallback={<TasksLoading />}>
      <Tasks {...props} />
    </Suspense>
  );
}

function TasksLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-2/3" />
      <Skeleton className="mt-12 h-72 w-full rounded-card" />
    </div>
  );
}

const first = (name: string | null) => (name ?? "").trim().split(/\s+/)[0] ?? "";

function view(t: FamilyTask, me: string, today: string): TaskView {
  const due = t.dueOn;
  const label = due
    ? due < today
      ? "Overdue"
      : due === today
        ? "Due today"
        : due === addDays(today, 1)
          ? "Due tomorrow"
          : `Due ${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${due}T00:00:00Z`))}`
    : null;
  const meta: string[] = [];
  if (t.source === "mail" && t.addedByName) meta.push(`From ${first(t.addedByName)}'s mail`);
  if (t.private) meta.push("Only you");
  else if (t.assigneeId === me) meta.push("For you");
  else if (t.assigneeName) meta.push(`For ${first(t.assigneeName)}`);
  if (t.source === "chat" && t.addedByName) meta.push(`Added by ${first(t.addedByName)}`);
  return {
    id: t.id,
    title: t.title,
    due: label,
    urgent: Boolean(due && due <= addDays(today, 1)),
    amount:
      t.amount && t.currency
        ? `${t.currency} ${Number(t.amount).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : null,
    meta,
    fromMail: t.source === "mail",
    done: Boolean(t.doneAt),
  };
}

async function Tasks(_props: PageProps<"/tasks">) {
  const p = await requireMember();
  const now = new Date();
  const [data, timeZone, shell] = await Promise.all([
    loadTasks(db(), p.userId),
    userTimeZone(db(), p.userId),
    loadShell(db(), p, now),
  ]);
  const today = localDate(now, timeZone);
  const open = data.open.map((t) => view(t, p.userId, today));
  const urgent = open.filter((t) => t.urgent).length;
  const style = p.member?.style;

  return (
    <AppShell shell={shell} current="tasks">
      <PageHead
        title="Tasks"
        sub="What the family has to do: added in chat, or found in mail by Otie, which tells whoever handles it."
        pose="think"
        line={
          urgent
            ? say(style, {
                direct: `${urgent} due now.`,
                warm: `${urgent === 1 ? "One thing is" : `${urgent} things are`} due now.`,
                playful: `${urgent} on the clock.`,
              })
            : open.length === 0
              ? say(style, {
                  direct: "Nothing to do.",
                  warm: "Nothing on the list. I'll add what your mail needs.",
                  playful: "All clear!",
                })
              : say(style, {
                  direct: `${open.length} open.`,
                  warm: "Nothing urgent. Here's what's coming up.",
                  playful: "Nothing on fire.",
                })
        }
      />
      <div className="otie-page">
        <div className="otie-stack otie-in">
          <Card id="open" title="To do" flush={open.length > 0}>
            {open.length === 0 ? (
              <EmptyState title="Nothing to do.">
                Add one below or in your chat, like &ldquo;add renew passports by 1 Dec for
                Ravi&rdquo;. Bills and forms from your mail land here by themselves.
              </EmptyState>
            ) : (
              <ul>
                {open.map((t) => (
                  <TaskRow key={t.id} t={t} />
                ))}
              </ul>
            )}
          </Card>
          <Card id="add" title="Add a task">
            <AddTask />
          </Card>
          {data.done.length > 0 ? (
            <Card id="done" title="Done this week" flush>
              <ul>
                {data.done.map((t) => (
                  <TaskRow key={t.id} t={view(t, p.userId, today)} />
                ))}
              </ul>
            </Card>
          ) : null}
          <Card id="who" title="Who handles what">
            <p className="mb-2 text-[14px] text-ink-2">
              Mail about these, from a mailbox shared with the family, goes to this person (nobody:
              whoever&rsquo;s mailbox it is).
              {data.isParent ? "" : " A parent sets it."} Mail from a busy-or-free mailbox (work)
              always stays with its owner.
            </p>
            {DUTY_AREAS.map((d) => (
              <SetRow key={d.area} title={d.label} sub={d.hint}>
                <DutySelect
                  area={d.area}
                  label={d.label}
                  value={data.duties[d.area] ?? ""}
                  adults={data.adults.map((a) => ({ userId: a.userId, name: first(a.name) }))}
                  disabled={!data.isParent}
                />
              </SetRow>
            ))}
          </Card>
          <Card id="alerts" title="Mail alerts">
            <SetRow
              title="Check my mail for things to do"
              sub="Every few minutes, in all your connected mailboxes. Urgent mail within about 5 minutes; never in your quiet hours."
            >
              <AlertsSwitch on={data.alertsOn} />
            </SetRow>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
