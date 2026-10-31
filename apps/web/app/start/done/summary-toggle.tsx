"use client";

import { useState, useTransition } from "react";
import { toggleDailySummary } from "../actions";

/** "One summary at 6:00 pm" at the person's own time (on by default); saved at once. */
export function SummaryToggle({ defaultOn, at }: { defaultOn: boolean; at: string }) {
  const [on, setOn] = useState(defaultOn);
  const [pending, start] = useTransition();
  return (
    <label className="mt-6 flex cursor-pointer items-start justify-between gap-4 rounded-2xl border border-line bg-white p-4">
      <span>
        <span className="block text-base font-medium">One summary at {at}</span>
        <span className="mt-0.5 block text-[14px] leading-relaxed text-muted">
          What&rsquo;s coming up for you, once a day. Reply &ldquo;less&rdquo; any time.
        </span>
      </span>
      <input
        type="checkbox"
        checked={on}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.checked;
          setOn(next);
          start(() => toggleDailySummary(next));
        }}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className="relative mt-0.5 h-7 w-12 shrink-0 rounded-full bg-line-strong transition-colors peer-checked:bg-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus after:absolute after:top-1 after:left-1 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:after:translate-x-5"
      />
    </label>
  );
}
