"use client";

import { useActionState, useState, useTransition } from "react";
import { buttonClass, inputClass, labelClass } from "../_components/ui";
import { deleteAutomation, type EditState, editSchedule, toggleAutomation } from "./actions";

const DAY_OPTIONS = [
  ["MO", "Monday"],
  ["TU", "Tuesday"],
  ["WE", "Wednesday"],
  ["TH", "Thursday"],
  ["FR", "Friday"],
  ["SA", "Saturday"],
  ["SU", "Sunday"],
] as const;

/** One automation: on/off (saved at once), schedule and last run, Edit and Remove. */
export function AutomationRow({
  id,
  name,
  description,
  on,
  at,
  day,
  schedule,
  lastRun,
  managed,
}: {
  id: string;
  name: string;
  description: string;
  on: boolean;
  at: string;
  day: string | null;
  schedule: string;
  lastRun: string | null;
  managed: boolean;
}) {
  const [enabled, setEnabled] = useState(on);
  const [pending, start] = useTransition();
  const [state, edit, saving] = useActionState<EditState, FormData>(editSchedule, {
    ok: false,
    error: null,
  });
  const switchId = `on-${id}`;
  return (
    <li className="p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-base leading-snug font-medium">{name}</p>
          <p className="text-[14px] text-muted">{description}</p>
          <p className="mt-1 text-[14px] text-ink">
            {schedule}
            {lastRun ? <span className="text-muted"> · last run {lastRun}</span> : null}
          </p>
        </div>
        <label htmlFor={switchId} className="flex min-h-11 items-center gap-2 text-[14px]">
          <span className="sr-only">{name}</span>
          <span aria-hidden>{enabled ? "On" : "Off"}</span>
          <input
            id={switchId}
            type="checkbox"
            role="switch"
            checked={enabled}
            disabled={pending}
            onChange={(e) => {
              const next = e.target.checked;
              setEnabled(next);
              start(async () => {
                if (!(await toggleAutomation(id, next))) setEnabled(!next);
              });
            }}
            className="size-5 accent-[var(--color-ink)]"
          />
        </label>
      </div>
      <details className="mt-2">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-[15px] font-medium text-ink">
          Edit
        </summary>
        <form action={edit} className="mt-2 space-y-3">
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
              className={`${inputClass} mt-1`}
            />
          </div>
          {day && (
            <div>
              <label htmlFor={`day-${id}`} className={labelClass}>
                Day
              </label>
              <select
                id={`day-${id}`}
                name="day"
                defaultValue={day}
                className={`${inputClass} mt-1`}
              >
                {DAY_OPTIONS.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p role="status" className="min-h-5 text-[14px] text-muted">
            {state.error ?? (state.ok ? "Saved." : "")}
          </p>
          <div className="flex gap-2.5">
            <button className={buttonClass.secondary} disabled={saving}>
              Save
            </button>
            {!managed && (
              <button
                type="button"
                className={`${buttonClass.quiet} text-danger`}
                disabled={pending}
                onClick={() => start(async () => void (await deleteAutomation(id)))}
              >
                Remove
              </button>
            )}
          </div>
          {managed && (
            <p className="text-[13px] text-muted">
              The daily summary can&rsquo;t be removed; turn it off instead. You can also reply
              &ldquo;less&rdquo; or &ldquo;stop summaries&rdquo; in your chat.
            </p>
          )}
        </form>
      </details>
    </li>
  );
}
