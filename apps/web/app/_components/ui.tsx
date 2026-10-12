import Image from "next/image";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/**
 * The portal's building blocks: one job per screen, one heading, short lines, one primary
 * button in the thumb zone and a quiet secondary link (onboarding-research §6.2).
 */

export const buttonClass = {
  primary:
    "inline-flex min-h-13 w-full items-center justify-center gap-2 rounded-lg bg-brand px-5 text-[17px] font-medium text-white transition-[background-color,transform] duration-150 ease-(--ease-out-strong) hover:bg-brand-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60",
  secondary:
    "inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-line bg-white px-5 text-base font-medium text-ink transition-[background-color,transform] duration-150 ease-(--ease-out-strong) hover:bg-mist active:scale-[0.97] disabled:opacity-60",
  quiet:
    "inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-base font-medium text-brand underline-offset-4 hover:underline",
} as const;

export const inputClass =
  "block min-h-13 w-full rounded-lg border border-line bg-white px-4 text-[17px] placeholder:text-[#8b8d94] focus:border-brand focus:outline-none";

const STEP_LABELS = { 1: "You", 2: "Your AI", 3: "Apps", 4: "WhatsApp" } as const;

export function Screen({
  step,
  texture,
  header,
  children,
  actions,
}: {
  step?: 1 | 2 | 3 | 4 | undefined;
  texture?: "grid" | "dither" | undefined;
  header?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col">
      {texture && <Texture kind={texture} />}
      <header className="mx-auto flex w-full max-w-md items-center justify-between gap-4 px-5 pt-5 pb-2">
        <Link href="/" className="-m-2 rounded-lg p-2" aria-label="Rift home">
          <Image src="/rift-logo.svg" alt="Rift" width={52} height={18} priority />
        </Link>
        {step ? <Progress step={step} /> : header}
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-5 pt-6 pb-4">
        {children}
      </main>
      {actions && (
        <div className="sticky bottom-0 mx-auto w-full max-w-md bg-gradient-to-t from-white via-white to-white/0 px-5 pt-6 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {actions}
        </div>
      )}
    </div>
  );
}

function Texture({ kind }: { kind: "grid" | "dither" }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[420px]">
      <Image
        src={kind === "grid" ? "/cta-pattern.webp" : "/chat-dither.webp"}
        alt=""
        fill
        sizes="100vw"
        className={kind === "grid" ? "object-cover opacity-90" : "object-cover opacity-[0.12]"}
        priority
      />
      <div className="absolute inset-0 bg-gradient-to-b from-white/0 via-white/40 to-white" />
    </div>
  );
}

export function Progress({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <div
      className="flex items-center gap-3"
      role="img"
      aria-label={`Step ${step} of 4: ${STEP_LABELS[step]}`}
    >
      <span className="text-sm font-medium text-muted tabular-nums" aria-hidden>
        {STEP_LABELS[step]} · {step} of 4
      </span>
      <div className="flex gap-1" aria-hidden>
        {[1, 2, 3, 4].map((n) => (
          <span
            key={n}
            className={`h-1.5 w-5 rounded-full ${n <= step ? "bg-brand" : "bg-mist"}`}
          />
        ))}
      </div>
    </div>
  );
}

export function Title({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h1
      id={id}
      className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-balance text-ink"
    >
      {children}
    </h1>
  );
}

export function Lead({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-[17px] leading-relaxed text-pretty text-muted">{children}</p>;
}

export function Small({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`text-[15px] leading-relaxed text-muted ${className}`}>{children}</p>;
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-line bg-surface p-4 ${className}`}>{children}</div>
  );
}

export function ButtonLink({
  variant = "primary",
  className = "",
  ...props
}: ComponentProps<typeof Link> & { variant?: keyof typeof buttonClass }) {
  return <Link {...props} className={`${buttonClass[variant]} ${className}`} />;
}

export function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="mt-6 space-y-3">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-base leading-relaxed">
          <span
            aria-hidden
            className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand/10 text-sm font-medium text-brand tabular-nums"
          >
            {i + 1}
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ol>
  );
}

export function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3 py-3">
      <span
        aria-hidden
        className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-sm ${ok ? "bg-brand-green text-white" : "bg-mist text-muted"}`}
      >
        {ok ? "✓" : "–"}
      </span>
      <span className="text-base leading-relaxed">{children}</span>
    </li>
  );
}

/** A WhatsApp-style bubble in Rift colours: the user in brand blue, Rift in mist. */
export function Bubble({ from, children }: { from: "me" | "rift"; children: ReactNode }) {
  return (
    <div className={`flex ${from === "me" ? "justify-end" : "justify-start"}`}>
      <p
        className={`max-w-[85%] px-4 py-2.5 text-[15px] leading-snug ${
          from === "me"
            ? "rounded-[20px] rounded-br-[6px] bg-brand text-white"
            : "rounded-[20px] rounded-bl-[6px] bg-mist text-ink"
        }`}
      >
        {children}
      </p>
    </div>
  );
}

export function Footer() {
  return (
    <nav aria-label="Legal" className="mt-8 flex gap-4 text-sm text-muted">
      <Link className="underline-offset-4 hover:underline" href="/privacy">
        Privacy
      </Link>
      <Link className="underline-offset-4 hover:underline" href="/terms">
        Terms
      </Link>
    </nav>
  );
}

export function Loading() {
  return (
    <div className="mx-auto w-full max-w-md px-5 pt-20" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="h-8 w-3/4 animate-pulse rounded-lg bg-mist" />
      <div className="mt-4 h-4 w-full animate-pulse rounded bg-mist" />
      <div className="mt-2 h-4 w-5/6 animate-pulse rounded bg-mist" />
      <div className="mt-10 h-13 w-full animate-pulse rounded-lg bg-mist" />
    </div>
  );
}
