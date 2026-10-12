"use client";

import { useActionState, useEffect } from "react";
import { buttonClass, inputClass } from "../_components/ui";
import { GoogleMark } from "../_components/google-button";
import { begin, type StartState } from "./actions";

export function StartForm() {
  const [state, action, pending] = useActionState<StartState, FormData>(begin, { error: null });
  useEffect(() => {
    if (state.go) window.location.assign(state.go);
  }, [state]);
  return (
    <form action={action} className="mt-7 flex flex-1 flex-col">
      <label htmlFor="name" className="block text-base font-medium">
        Your first name
      </label>
      <input
        id="name"
        name="name"
        autoComplete="given-name"
        autoCapitalize="words"
        maxLength={40}
        required
        className={`${inputClass} mt-1.5`}
        aria-describedby="name-error"
      />
      <p id="name-error" aria-live="polite" className="mt-1.5 min-h-5 text-sm text-danger">
        {state.error}
      </p>
      <div className="mt-auto space-y-3 pt-8">
        <button
          name="via"
          value="google"
          className={buttonClass.primary}
          disabled={pending || Boolean(state.go)}
        >
          <GoogleMark />
          Continue with Google
        </button>
        <button name="via" value="email" className={buttonClass.secondary} disabled={pending}>
          Use email instead
        </button>
        <p className="pt-1 text-center text-sm text-muted">
          Google only shares your name and email. We ask about your calendar later, if you want.
        </p>
      </div>
    </form>
  );
}
