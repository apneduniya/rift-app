"use client";

import { Clock, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { Switch } from "../_components/controls";
import { buttonClass, inputClass, labelClass, Notice, StatusChip } from "../_components/ui";
import { type EditState, editSchedule, toggleAutomation } from "./actions";

const DAY_OPTIONS = [
  ["MO", "Monday"],
  ["TU", "Tuesday"],
  ["WE", "Wednesday"],
  ["TH", "Thursday"],
  ["FR", "Friday"],
  ["SA", "Saturday"],
  ["SU", "Sunday"],
] as const;

/**
 * One automation (prototype `.au`): on/off (saved at once), name, schedule, the last run and its
 * result, and Edit (the `?edit=` drawer). A run that didn't work shows why, and "Fix it" when
 * the fix is certain.
 */
export function AutomationRow({
  id,
  name,
  on,
  schedule,
  lastRun,
  problem,
  fix,
}: {
  id: string;
  name: string;
  on: boolean;
  schedule: string;
  /** "Last run Mon 8:00 am · Sent", or null before the first run. */
  lastRun: string | null;
  /** Why the last run didn't work, when it didn't. */
  problem: string | null;
  fix: string | null;
}) {
  const [enabled, setEnabled] = useState(on);
  const [pending, start] = useTransition();
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-line/70 px-5.5 py-4 first:border-t-0">
      <Switch
        label={name}
        checked={enabled}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.checked;
          setEnabled(next);
          start(async () => {
            if (!(await toggleAutomation(id, next))) setEnabled(!next);
          });
        }}
      />
      <div className="min-w-0">
        <p className={`font-semibold ${enabled ? "" : "text-muted"}`}>{name}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <Clock aria-hidden className="size-3.5" strokeWidth={1.8} />
            {schedule}
          </span>
          {!enabled ? (
            <span>Paused</span>
          ) : problem ? (
            <>
              <StatusChip tone="warn">
                <TriangleAlert aria-hidden className="size-3.5" />
                Last run: {problem}
              </StatusChip>
              {fix ? (
                <Link href={fix} className={buttonClass.link}>
                  Fix it
                </Link>
              ) : null}
            </>
          ) : lastRun ? (
            <span>{lastRun}</span>
          ) : (
            <span>Not run yet</span>
          )}
        </p>
      </div>
      <Link
        href={`/automations?edit=${encodeURIComponent(id)}`}
        scroll={false}
        className={buttonClass.quiet}
        aria-label={`Edit ${name}`}
      >
        Edit
      </Link>
    </li>
  );
}

/** The edit drawer's form: a new time, and the day for a weekly one. Closes once saved. */
export function EditSchedule({ id, at, day }: { id: string; at: string; day: string | null }) {
  const router = useRouter();
  const [state, edit, saving] = useActionState<EditState, FormData>(
    async (prev, form) => {
      const r = await editSchedule(prev, form);
      if (r.ok) router.replace("/automations", { scroll: false });
      return r;
    },
    { ok: false, error: null },
  );
  return (
    <form action={edit} className="space-y-4">
      <input type="hidden" name="id" value={id} />
      <div>
        <label htmlFor={`at-${id}`} className={labelClass}>
          Time
        </label>
        <input
          id={`at-${id}`}
          name="at"
          type="time"
          required
          defaultValue={at}
          className={`${inputClass} mt-1.5`}
        />
      </div>
      {day && (
        <div>
          <label htmlFor={`day-${id}`} className={labelClass}>
            Day
          </label>
          <select id={`day-${id}`} name="day" defaultValue={day} className={`${inputClass} mt-1.5`}>
            {DAY_OPTIONS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
      )}
      {state.error ? <Notice role="alert">{state.error}</Notice> : null}
      <button className={buttonClass.smallDark} disabled={saving}>
        {saving ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
