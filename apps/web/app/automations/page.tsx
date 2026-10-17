import type { Metadata } from "next";
import { Suspense } from "react";
import { listApprovals, userTimeZone } from "@/lib/activity";
import { listAutomations, outcomeLabel } from "@/lib/automations";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { formatWhen } from "@/lib/when";
import { AppNav } from "../_components/app-nav";
import { buttonClass, Group, Lead, Loading, Screen, Title } from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { addSuggestion } from "./actions";
import { AutomationRow } from "./automation-row";

export const metadata: Metadata = { title: "Automations" };

/**
 * Automations (MVP scope Part 6 C): the scheduled jobs that run on the person's AI plan, with
 * on/off, schedule and last run; add from suggestions (the routine templates), edit, remove. They
 * only read and report to the person (v1 templates), so they start on.
 */
export default function AutomationsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Automations />
    </Suspense>
  );
}

async function Automations() {
  const p = await requireMember();
  const now = new Date();
  const [{ automations, suggestions }, timeZone, { pending }] = await Promise.all([
    listAutomations(db(), p.userId),
    userTimeZone(db(), p.userId),
    listApprovals(db(), p.userId, now),
  ]);
  return (
    <Screen header={<SignOut />}>
      <AppNav current="automations" pending={pending.length} />
      <Title>Automations</Title>
      <Lead>
        What Otie does on a schedule, on your AI plan. It only reads and tells you; anything that
        reaches other people still asks first.
      </Lead>

      {automations.length === 0 ? (
        <p className="mt-8 text-[15px] text-muted">Nothing scheduled yet.</p>
      ) : (
        <Group as="ul" className="mt-8">
          {automations.map((a) => (
            <AutomationRow
              key={a.id}
              id={a.id}
              name={a.name}
              description={a.description}
              on={a.on}
              at={a.at}
              day={a.day}
              schedule={a.schedule}
              lastRun={
                a.lastRun
                  ? `${formatWhen(a.lastRun.at, timeZone, now)} (${outcomeLabel(a.lastRun.outcome).toLowerCase()})`
                  : null
              }
              managed={a.managed}
            />
          ))}
        </Group>
      )}

      {suggestions.length > 0 && (
        <>
          <h2 className="mt-10 text-[17px] font-semibold">Suggestions</h2>
          <Group as="ul" className="mt-3">
            {suggestions.map((s) => (
              <li key={s.slug} className="flex items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="text-base leading-snug font-medium">{s.name}</p>
                  <p className="text-[14px] text-muted">{s.description}</p>
                  <p className="mt-1 text-[14px] text-ink">{s.schedule}</p>
                </div>
                <form action={addSuggestion}>
                  <input type="hidden" name="slug" value={s.slug} />
                  <button className={buttonClass.small} aria-label={`Add ${s.name}`}>
                    Add
                  </button>
                </form>
              </li>
            ))}
          </Group>
        </>
      )}
      <p className="mt-6 text-[14px] leading-relaxed text-muted">
        Want something else? Describe it to Otie in your chat, like &ldquo;every Friday at 4pm, tell
        me what&rsquo;s due next week&rdquo;.
      </p>
    </Screen>
  );
}
