"use client";

import { Mail } from "lucide-react";
import { useActionState, useEffect } from "react";
import { actionsClass, buttonClass, inputClass, labelClass } from "../_components/ui";
import { GoogleMark } from "../_components/google-button";
import { begin, type StartState } from "./actions";

/** Without Google sign-in (no client yet), email is the only way in. */
export function StartForm({ google }: { google: boolean }) {
  const [state, action, pending] = useActionState<StartState, FormData>(begin, { error: null });
  useEffect(() => {
    if (state.go) window.location.assign(state.go);
  }, [state]);
  return (
    <form action={action} className="mt-8 flex flex-1 flex-col">
      <label htmlFor="name" className={labelClass}>
        Your first name
      </label>
      <input
        id="name"
        name="name"
        autoComplete="given-name"
        autoCapitalize="words"
        maxLength={40}
        required
        placeholder="e.g. Maya"
        className={`${inputClass} mt-2`}
        aria-invalid={state.error ? true : undefined}
        aria-describedby="name-error"
      />
      <p id="name-error" aria-live="polite" className="mt-2 min-h-5 text-sm text-danger">
        {state.error}
      </p>
      <div className={actionsClass}>
        {google ? (
          <>
            <button
              name="via"
              value="google"
              className={buttonClass.primary}
              disabled={pending || Boolean(state.go)}
            >
              <GoogleMark />
              Continue with Google
            </button>
            <button
              name="via"
              value="email"
              className={`${buttonClass.quiet} mt-2 w-full`}
              disabled={pending}
            >
              <Mail aria-hidden className="size-4" />
              Use email instead
            </button>
            <p className="mt-1 text-center text-[13px] text-muted">
              Google only shares your name and email with Rift.
            </p>
          </>
        ) : (
          <button name="via" value="email" className={buttonClass.primary} disabled={pending}>
            <Mail aria-hidden className="size-5" />
            Continue with email
          </button>
        )}
      </div>
    </form>
  );
}
