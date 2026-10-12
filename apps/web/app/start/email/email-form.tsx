"use client";

import Link from "next/link";
import { useActionState } from "react";
import { buttonClass, inputClass, Lead, Title } from "../../_components/ui";
import { type EmailState, emailStep } from "../actions";

export function EmailForm({ confirmEmail = null }: { confirmEmail?: string | null }) {
  const [state, action, pending] = useActionState<EmailState, FormData>(emailStep, {
    phase: "email",
    error: null,
  });

  if (state.phase === "code") {
    return (
      <form action={action} className="flex flex-1 flex-col" key="code">
        <Title>Check your email</Title>
        <Lead>
          We sent a 6-digit code to <span className="font-medium text-ink">{state.email}</span>. It
          works for 10 minutes.
        </Lead>
        {state.devCode && (
          <p className="mt-5 rounded-2xl border border-dashed border-line bg-surface p-4 text-[15px]">
            <span className="font-medium">Development:</span> no email is sent. Your code is{" "}
            <span className="font-mono font-medium tracking-widest">{state.devCode}</span>
          </p>
        )}
        <label htmlFor="code" className="mt-7 block text-base font-medium">
          Code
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
          className={`${inputClass} mt-1.5 font-mono tracking-[0.3em]`}
          aria-describedby="code-error"
        />
        <p id="code-error" aria-live="polite" className="mt-1.5 min-h-5 text-sm text-danger">
          {state.error}
        </p>
        <div className="mt-auto space-y-2 pt-8">
          <button name="intent" value="verify" className={buttonClass.primary} disabled={pending}>
            {pending ? "Checking…" : "Continue"}
          </button>
          <button
            name="intent"
            value="change"
            formNoValidate
            className={`${buttonClass.quiet} w-full`}
          >
            Use a different email, or send a new code
          </button>
        </div>
      </form>
    );
  }

  return (
    <form action={action} className="flex flex-1 flex-col" key="email">
      <Title>Use your email</Title>
      <Lead>We&rsquo;ll email you a code. No password needed.</Lead>
      {confirmEmail && (
        <p role="status" className="mt-5 rounded-2xl bg-warn-bg p-4 text-base">
          Please confirm this email with a code to finish signing in with Google.
        </p>
      )}
      <label htmlFor="email" className="mt-7 block text-base font-medium">
        Email address
      </label>
      <input
        id="email"
        name="email"
        type="email"
        inputMode="email"
        autoComplete="email"
        defaultValue={confirmEmail ?? undefined}
        required
        className={`${inputClass} mt-1.5`}
        aria-describedby="email-error"
      />
      <p id="email-error" aria-live="polite" className="mt-1.5 min-h-5 text-sm text-danger">
        {state.error}
      </p>
      <div className="mt-auto space-y-2 pt-8">
        <button name="intent" value="send" className={buttonClass.primary} disabled={pending}>
          {pending ? "Sending…" : "Send me a code"}
        </button>
        <Link href="/start" className={`${buttonClass.quiet} w-full`}>
          Back
        </Link>
      </div>
    </form>
  );
}
