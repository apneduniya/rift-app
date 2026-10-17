"use client";

import type { ChatStyle, MemberColour } from "@rift/db";
import { useActionState } from "react";
import { COLOUR_NAME, STYLE_COPY } from "@/lib/style";
import { actionsClass, buttonClass, memberColourClass } from "../../_components/ui";
import { choosePersonality, type PersonalityState } from "../actions";

/** Style and colour pickers: native radio groups, so they work with a keyboard and no script. */
export function PersonalityForm({
  styles,
  recommended,
  colours,
  defaults,
}: {
  styles: ChatStyle[];
  recommended: ChatStyle;
  colours: Array<{ id: MemberColour; taken: boolean }>;
  defaults: { style: ChatStyle; colour: MemberColour | null };
}) {
  const [state, action, pending] = useActionState<PersonalityState, FormData>(choosePersonality, {
    error: null,
  });
  return (
    <form action={action} className="mt-8 flex flex-1 flex-col">
      <fieldset>
        <legend className="text-[15px] font-medium">Your style</legend>
        <div className="mt-3 space-y-2.5">
          {styles.map((id) => (
            <label
              key={id}
              className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line bg-white p-4 has-checked:border-ink has-checked:shadow-[0_0_0_1px_var(--color-ink)]"
            >
              <input
                type="radio"
                name="style"
                value={id}
                defaultChecked={defaults.style === id}
                className="mt-1 size-4 accent-[var(--color-ink)]"
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2">
                  <span className="text-base font-medium">{STYLE_COPY[id].name}</span>
                  {id === recommended && (
                    <span className="text-[13px] font-medium text-accent">Recommended</span>
                  )}
                </span>
                <span className="block text-[14px] text-muted">{STYLE_COPY[id].line}</span>
                <span className="mt-2 block rounded-xl bg-subtle px-3 py-2 text-[14px] text-ink">
                  &ldquo;{STYLE_COPY[id].sample}&rdquo;
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-8">
        <legend className="text-[15px] font-medium">Your colour on the family calendar</legend>
        <div className="mt-3 flex flex-wrap gap-2.5">
          {colours.map((c) => (
            <label
              key={c.id}
              className={`relative flex min-h-11 items-center gap-2 rounded-full border border-line bg-white py-1.5 pr-3.5 pl-1.5 text-[14px] has-checked:border-ink has-checked:shadow-[0_0_0_1px_var(--color-ink)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-cinnamon ${c.taken ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
            >
              <input
                type="radio"
                name="colour"
                value={c.id}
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
        <p className="mt-2 text-[13px] text-muted">No two people in a family share a colour.</p>
      </fieldset>

      <p role="alert" className="mt-4 min-h-5 text-sm text-danger">
        {state.error}
      </p>
      <div className={actionsClass}>
        <button className={buttonClass.primary} disabled={pending}>
          Continue
        </button>
      </div>
    </form>
  );
}
