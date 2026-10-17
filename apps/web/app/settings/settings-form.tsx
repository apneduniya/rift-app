"use client";

import type { ChatStyle, MemberColour } from "@rift/db";
import { useActionState } from "react";
import { COLOUR_NAME, STYLE_COPY } from "@/lib/style";
import { buttonClass, inputClass, labelClass, memberColourClass } from "../_components/ui";
import { type SettingsState, updateSettings } from "./actions";

export interface SettingsDefaults {
  style: ChatStyle | null;
  colour: MemberColour | null;
  dailySummary: boolean;
  summaryAt: string;
  summaryLevel: "full" | "less";
  quietStart: string | null;
  quietEnd: string | null;
  emailBackup: boolean;
}

const fieldset = "rounded-2xl border border-line bg-white p-4";
const legend = "px-1 text-[15px] font-semibold";

/** Every personal choice in one form; native controls, so it works with a keyboard and no script. */
export function SettingsForm({
  styles,
  colours,
  defaults,
  timeZone,
}: {
  styles: readonly ChatStyle[];
  colours: Array<{ id: MemberColour; taken: boolean }>;
  defaults: SettingsDefaults;
  timeZone: string;
}) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(updateSettings, {
    ok: false,
    error: null,
  });
  return (
    <form action={action} className="mt-8 space-y-5">
      <fieldset className={fieldset}>
        <legend className={legend}>How Otie talks to you</legend>
        <div className="mt-2 space-y-2">
          {styles.map((id) => (
            <label
              key={id}
              className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl p-2 has-checked:bg-subtle"
            >
              <input
                type="radio"
                name="style"
                value={id}
                required
                defaultChecked={(defaults.style ?? styles[0]) === id}
                className="mt-1 size-4 accent-[var(--color-ink)]"
              />
              <span>
                <span className="block text-[15px] font-medium">{STYLE_COPY[id].name}</span>
                <span className="block text-[14px] text-muted">{STYLE_COPY[id].line}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={fieldset}>
        <legend className={legend}>Your colour</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {colours.map((c) => (
            <label
              key={c.id}
              className={`relative flex min-h-11 items-center gap-2 rounded-full border border-line bg-white py-1.5 pr-3.5 pl-1.5 text-[14px] has-checked:border-ink has-checked:shadow-[0_0_0_1px_var(--color-ink)] has-focus-visible:outline-2 has-focus-visible:outline-cinnamon ${c.taken ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
            >
              <input
                type="radio"
                name="colour"
                value={c.id}
                required
                disabled={c.taken}
                defaultChecked={defaults.colour === c.id}
                className="sr-only"
              />
              <span
                aria-hidden
                className={`size-7 rounded-full ${memberColourClass[c.id]?.bg ?? ""}`}
              />
              {COLOUR_NAME[c.id]}
              {c.taken && <span className="sr-only"> (taken)</span>}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={fieldset}>
        <legend className={legend}>Daily summary</legend>
        <label className="mt-2 flex min-h-11 cursor-pointer items-center justify-between gap-3">
          <span className="text-[15px]">Send me one summary a day in my chat</span>
          <input
            type="checkbox"
            role="switch"
            name="dailySummary"
            defaultChecked={defaults.dailySummary}
            className="size-5 accent-[var(--color-ink)]"
          />
        </label>
        <label htmlFor="summaryAt" className={`${labelClass} mt-3`}>
          Time
        </label>
        <input
          id="summaryAt"
          name="summaryAt"
          type="time"
          required
          defaultValue={defaults.summaryAt}
          className={`${inputClass} mt-1`}
          aria-describedby="tz"
        />
        <label htmlFor="summaryLevel" className={`${labelClass} mt-3`}>
          How much
        </label>
        <select
          id="summaryLevel"
          name="summaryLevel"
          defaultValue={defaults.summaryLevel}
          className={`${inputClass} mt-1`}
        >
          <option value="full">What&rsquo;s worth knowing</option>
          <option value="less">Less: only what needs me</option>
        </select>
        <p className="mt-2 text-[13px] text-muted">
          Nothing is sent on a day with nothing worth saying.
        </p>
      </fieldset>

      <fieldset className={fieldset}>
        <legend className={legend}>Quiet hours</legend>
        <p className="mt-1 text-[14px] text-muted">
          No summaries or scheduled updates in these hours. Leave both empty for none.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="quietStart" className={labelClass}>
              From
            </label>
            <input
              id="quietStart"
              name="quietStart"
              type="time"
              defaultValue={defaults.quietStart ?? ""}
              className={`${inputClass} mt-1`}
            />
          </div>
          <div>
            <label htmlFor="quietEnd" className={labelClass}>
              To
            </label>
            <input
              id="quietEnd"
              name="quietEnd"
              type="time"
              defaultValue={defaults.quietEnd ?? ""}
              className={`${inputClass} mt-1`}
            />
          </div>
        </div>
        <p id="tz" className="mt-2 text-[13px] text-muted">
          Times are in your time zone ({timeZone}).
        </p>
      </fieldset>

      <fieldset className={fieldset}>
        <legend className={legend}>Backup channel</legend>
        <label className="mt-2 flex min-h-11 cursor-pointer items-center justify-between gap-3">
          <span className="text-[15px]">If WhatsApp is down, email me the same message</span>
          <input
            type="checkbox"
            role="switch"
            name="emailBackup"
            defaultChecked={defaults.emailBackup}
            className="size-5 accent-[var(--color-ink)]"
          />
        </label>
        <p className="mt-1 text-[13px] text-muted">
          Your choice is saved now; backup emails start soon.
        </p>
      </fieldset>

      <p role="status" aria-live="polite" className="min-h-5 text-[14px]">
        {state.error ? (
          <span className="text-danger">{state.error}</span>
        ) : state.ok ? (
          <span className="text-ok">Saved.</span>
        ) : null}
      </p>
      <button className={buttonClass.primary} disabled={pending}>
        Save
      </button>
    </form>
  );
}
