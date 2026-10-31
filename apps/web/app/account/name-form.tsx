"use client";

import { useActionState } from "react";
import { buttonClass, inputClass, labelClass } from "../_components/ui";
import { type NameState, updateName } from "./actions";

/** Your name, as your family and Otie see it. */
export function NameForm({ name }: { name: string | null }) {
  const [state, action, pending] = useActionState<NameState, FormData>(updateName, {
    ok: false,
    error: null,
  });
  return (
    <form action={action} className="py-3.5 first:pt-1">
      <label htmlFor="account-name" className={labelClass}>
        Your name
      </label>
      <span id="account-name-sub" className="block text-[13px] text-muted">
        What your family and Otie call you.
      </span>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <input
          id="account-name"
          name="name"
          defaultValue={name ?? ""}
          required
          maxLength={40}
          autoComplete="name"
          aria-describedby="account-name-sub account-name-status"
          aria-invalid={state.error ? true : undefined}
          className={`${inputClass} min-w-0 flex-[1_1_220px]`}
        />
        <button type="submit" disabled={pending} className={buttonClass.small}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
      <p
        id="account-name-status"
        role="status"
        aria-live="polite"
        className={`mt-1.5 min-h-5 text-[13px] ${state.error ? "text-danger" : "text-muted"}`}
      >
        {pending ? "" : (state.error ?? (state.ok ? "Saved." : ""))}
      </p>
    </form>
  );
}
