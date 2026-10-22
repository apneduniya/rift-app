"use client";

import type { ChatStyle, MemberColour } from "@rift/db";
import { useActionState } from "react";
import { COLOUR_NAME, STYLE_COPY } from "@/lib/style";
import { OptionCard, Swatches } from "../../_components/controls";
import { actionsClass, buttonClass } from "../../_components/ui";
import { choosePersonality, type PersonalityState } from "../actions";

/**
 * Style and colour pickers (prototype `index.html?step=3`): native radio groups, so they work
 * with a keyboard and no script. Otie's pose, line and disc follow the checked radios in CSS.
 */
export function PersonalityForm({
  styles,
  recommended,
  colours,
  defaults,
}: {
  styles: ChatStyle[];
  recommended: ChatStyle;
  colours: Array<{ id: MemberColour; takenBy: string | null }>;
  defaults: { style: ChatStyle; colour: MemberColour | null };
}) {
  const [state, action, pending] = useActionState<PersonalityState, FormData>(choosePersonality, {
    error: null,
  });
  return (
    <form action={action} className="otie-in mt-8 flex flex-1 flex-col">
      <fieldset className="grid gap-3">
        <legend className="sr-only">How Otie talks to you</legend>
        {styles.map((id) => (
          <OptionCard
            key={id}
            name="style"
            value={id}
            title={STYLE_COPY[id].name}
            line={STYLE_COPY[id].line}
            tag={id === recommended ? "Recommended" : null}
            defaultChecked={defaults.style === id}
          />
        ))}
      </fieldset>

      <fieldset className="mt-7">
        <legend className="text-[15px] font-semibold text-ink-2">
          Your colour on the family calendar
        </legend>
        <div className="mt-2 -ml-1.5">
          <Swatches
            colours={colours.map((c) => ({
              id: c.id,
              label: COLOUR_NAME[c.id],
              takenBy: c.takenBy,
            }))}
            defaultValue={defaults.colour}
          />
        </div>
        <p className="mt-1 text-[13px] text-muted">
          No two people in a family share a colour. You can change both later in Settings.
        </p>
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
