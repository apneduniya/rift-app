"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import {
  actionsClass,
  buttonClass,
  inputClass,
  labelClass,
  Lead,
  Title,
} from "../../_components/ui";
import { type EmailState, emailStep } from "./actions";

/** `next`: an allowlisted page to return to after sign-in, re-checked by the action. */
export function EmailForm({ next = null }: { next?: string | null }) {
  const returnTo = next ? <input type="hidden" name="next" value={next} /> : null;
  const [state, action, pending] = useActionState<EmailState, FormData>(emailStep, {
    phase: "email",
    error: null,
  });

  if (state.phase === "code") {
    return (
      <form action={action} className="flex flex-1 flex-col" key="code">
        {returnTo}
        <Title>Check your email</Title>
        <Lead>
          We sent a 6-digit code to <span className="font-medium text-ink">{state.email}</span>. It
          works for 10 minutes.
        </Lead>
        {state.devCode && (
          <p className="mt-6 rounded-xl border border-dashed border-line-strong px-4 py-3 text-[15px] text-muted">
            <span className="font-mono text-[11px] font-medium tracking-wide uppercase">Dev</span>{" "}
            No email is sent. Your code is{" "}
            <span data-testid="dev-code" className="font-mono font-medium tracking-widest text-ink">
              {state.devCode}
            </span>
          </p>
        )}
        <label htmlFor="code" className={`${labelClass} mt-8`}>
          6-digit code
        </label>
        <input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
          placeholder="000000"
          className={`${inputClass} mt-2 text-center font-mono text-2xl tracking-[0.4em] placeholder:tracking-[0.4em]`}
          aria-invalid={state.error ? true : undefined}
          aria-describedby="code-error"
        />
        <p id="code-error" aria-live="polite" className="mt-2 min-h-5 text-sm text-danger">
          {state.error}
        </p>
        <div className={actionsClass}>
          <button name="intent" value="verify" className={buttonClass.primary} disabled={pending}>
            {pending ? "Checking…" : "Continue"}
          </button>
          <button
            name="intent"
            value="change"
            formNoValidate
            className={`${buttonClass.quiet} mt-2 w-full`}
          >
            Use a different email, or send a new code
          </button>
        </div>
      </form>
    );
  }

  return (
    <form action={action} className="flex flex-1 flex-col" key="email">
      {returnTo}
      <Title>Use your email</Title>
      <Lead>We&rsquo;ll email you a 6-digit code. No password needed.</Lead>
      <label htmlFor="name" className={`${labelClass} mt-8`}>
        Your first name
      </label>
      <input
        id="name"
        name="name"
        autoComplete="given-name"
        autoCapitalize="words"
        maxLength={40}
        placeholder="e.g. Maya"
        className={`${inputClass} mt-2`}
      />
      <label htmlFor="email" className={`${labelClass} mt-5`}>
        Email address
      </label>
      <input
        id="email"
        name="email"
        type="email"
        inputMode="email"
        autoComplete="email"
        required
        placeholder="you@example.com"
        className={`${inputClass} mt-2`}
        aria-invalid={state.error ? true : undefined}
        aria-describedby="email-error"
      />
      <p id="email-error" aria-live="polite" className="mt-2 min-h-5 text-sm text-danger">
        {state.error}
      </p>
      <div className={actionsClass}>
        <button name="intent" value="send" className={buttonClass.primary} disabled={pending}>
          {pending ? "Sending…" : "Send me a code"}
        </button>
        <Link
          href={next ? `/signin?next=${next}` : "/signin"}
          className={`${buttonClass.quiet} mt-2 w-full`}
        >
          <ArrowLeft aria-hidden className="size-4" />
          Back
        </Link>
      </div>
    </form>
  );
}
