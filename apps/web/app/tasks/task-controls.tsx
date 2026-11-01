"use client";

import { Check, Mail, TriangleAlert } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { Switch } from "../_components/controls";
import { buttonClass, inputClass, labelClass, Notice, StatusChip } from "../_components/ui";
import { type AddState, addTaskForm, setAlertsAction, setDutyAction, toggleTask } from "./actions";

export interface TaskView {
  id: string;
  title: string;
  /** "Due Sat 14 Nov", "Overdue" … or null. */
  due: string | null;
  urgent: boolean;
  amount: string | null;
  /** "For Ravi", "From Maya's mail", "Only you" … */
  meta: string[];
  fromMail: boolean;
  done: boolean;
}

/** One task: a tick (saved at once), the title, and when it is due and for whom. */
export function TaskRow({ t }: { t: TaskView }) {
  const [done, setDone] = useState(t.done);
  const [pending, start] = useTransition();
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 border-t border-line/70 px-5.5 py-3.5 first:border-t-0">
      <label className="relative inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          checked={done}
          disabled={pending}
          aria-label={`${t.title}: done`}
          onChange={(e) => {
            const next = e.target.checked;
            setDone(next);
            start(async () => {
              if (!(await toggleTask(t.id, next))) setDone(!next);
            });
          }}
          className="peer absolute inset-0 z-10 m-0 cursor-pointer appearance-none opacity-0"
        />
        <span
          aria-hidden
          className="flex size-6 items-center justify-center rounded-[7px] border-2 border-[#c9c5be] bg-white transition-colors peer-checked:border-ok peer-checked:bg-ok peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
        >
          {done ? <Check className="size-4 text-white" strokeWidth={3} /> : null}
        </span>
      </label>
      <div className="min-w-0">
        <p className={`font-semibold break-words ${done ? "text-muted line-through" : ""}`}>
          {t.title}
        </p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted">
          {t.due ? (
            t.urgent && !done ? (
              <StatusChip tone="warn">
                <TriangleAlert aria-hidden className="size-3.5" />
                {t.due}
              </StatusChip>
            ) : (
              <span>{t.due}</span>
            )
          ) : null}
          {t.amount ? <span className="tabular-nums">{t.amount}</span> : null}
          {t.fromMail ? (
            <span className="inline-flex items-center gap-1">
              <Mail aria-hidden className="size-3.5" strokeWidth={1.8} />
              {t.meta[0]}
            </span>
          ) : null}
          {(t.fromMail ? t.meta.slice(1) : t.meta).map((m) => (
            <span key={m}>{m}</span>
          ))}
        </p>
      </div>
    </li>
  );
}

/** Add a task: what, an optional date, and "only me". */
export function AddTask() {
  const [state, action, pending] = useActionState<AddState, FormData>(addTaskForm, {
    ok: false,
    error: null,
  });
  return (
    <form action={action} className="flex flex-wrap items-end gap-3" key={state.ok ? "x" : "y"}>
      <div className="min-w-[220px] flex-1">
        <label htmlFor="task-title" className={labelClass}>
          What needs doing
        </label>
        <input
          id="task-title"
          name="title"
          required
          maxLength={120}
          placeholder="Renew car insurance"
          className={`${inputClass} mt-1.5`}
        />
      </div>
      <div>
        <label htmlFor="task-due" className={labelClass}>
          By <span className="font-normal text-muted">(optional)</span>
        </label>
        <input id="task-due" name="due" type="date" className={`${inputClass} mt-1.5 w-auto!`} />
      </div>
      <label className="inline-flex min-h-11 items-center gap-2 text-[14px] text-ink-2">
        <input type="checkbox" name="private" className="size-4" />
        Only me
      </label>
      <button className={buttonClass.smallDark} disabled={pending}>
        Add
      </button>
      {state.error ? (
        <div className="basis-full">
          <Notice>{state.error}</Notice>
        </div>
      ) : null}
    </form>
  );
}

/** Who handles an area: a parent picks one of the family's parents, or nobody. */
export function DutySelect({
  area,
  label,
  value,
  adults,
  disabled,
}: {
  area: string;
  label: string;
  value: string;
  adults: Array<{ userId: string; name: string }>;
  disabled: boolean;
}) {
  const [v, setV] = useState(value);
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  return (
    <>
      <label htmlFor={`duty-${area}`} className="sr-only">
        Who handles {label}
      </label>
      <select
        id={`duty-${area}`}
        value={v}
        disabled={disabled || pending}
        onChange={(e) => {
          const next = e.target.value;
          const before = v;
          setV(next);
          setError(false);
          start(async () => {
            if (!(await setDutyAction(area, next))) {
              setV(before);
              setError(true);
            }
          });
        }}
        className={`${inputClass} w-auto! max-w-full min-w-0`}
      >
        <option value="">Nobody</option>
        {adults.map((a) => (
          <option key={a.userId} value={a.userId}>
            {a.name}
          </option>
        ))}
      </select>
      {error ? (
        <p role="alert" className="basis-full text-[14px] text-danger">
          That didn&rsquo;t save. Try again.
        </p>
      ) : null}
    </>
  );
}

/** The person's own mail alerts, on or off. */
export function AlertsSwitch({ on }: { on: boolean }) {
  const [enabled, setEnabled] = useState(on);
  const [pending, start] = useTransition();
  return (
    <Switch
      label="Mail alerts"
      checked={enabled}
      disabled={pending}
      onChange={(e) => {
        const next = e.target.checked;
        setEnabled(next);
        start(async () => {
          if (!(await setAlertsAction(next))) setEnabled(!next);
        });
      }}
    />
  );
}
