import { CheckCheck } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/**
 * The portal's building blocks: one job per screen, one heading, short lines, one primary
 * button in the thumb zone and a quiet secondary link (onboarding-research §6.2).
 *
 * Spacing is on a 4 px grid; type is 28/32 px titles, 17 px lead, 16 px body, 14–15 px small.
 */

const press =
  "transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-(--ease-out-strong) active:scale-[0.98] disabled:cursor-not-allowed disabled:active:scale-100";

export const buttonClass = {
  primary: `inline-flex min-h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-brand px-5 text-base font-medium text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_1px_2px_rgb(18_121_187/0.25)] hover:bg-brand-hover disabled:bg-mist disabled:text-muted disabled:shadow-none ${press}`,
  secondary: `inline-flex min-h-12 w-full items-center justify-center gap-2.5 rounded-xl border border-line-strong bg-white px-5 text-base font-medium text-ink hover:border-[#a1a1aa] hover:bg-subtle disabled:opacity-60 ${press}`,
  quiet:
    "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-[15px] font-medium text-muted underline-offset-4 transition-colors hover:text-ink hover:underline",
  /** Compact trailing action in a row ("Connect"). */
  small: `relative inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-white px-4 text-[15px] font-medium text-ink hover:border-[#a1a1aa] hover:bg-subtle disabled:opacity-60 after:absolute after:-inset-1 after:content-[''] ${press}`,
} as const;

export const inputClass =
  "block min-h-12 w-full rounded-xl border border-line-strong bg-white px-4 text-[17px] text-ink shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-[border-color,box-shadow] duration-150 placeholder:text-placeholder hover:border-[#a1a1aa] focus:border-brand focus:shadow-[0_0_0_3px_rgb(18_121_187/0.15)] focus:outline-none aria-invalid:border-danger disabled:bg-subtle";

export const labelClass = "block text-[15px] font-medium text-ink";

/**
 * The action area inside a form or main column: pinned to the bottom (thumb zone) on phones,
 * in normal flow after the content on larger screens.
 */
export const actionsClass =
  "sticky bottom-0 z-10 -mx-5 mt-auto bg-gradient-to-t from-white from-70% to-white/0 px-5 pt-8 pb-[max(1rem,env(safe-area-inset-bottom))] md:static md:mx-0 md:bg-none md:px-0 md:pt-10 md:pb-0";

const STEP_LABELS = { 1: "You", 2: "Your AI", 3: "Apps", 4: "WhatsApp" } as const;

/**
 * One screen: logo header (with step progress during sign-up), the content column, the
 * primary action pinned to the thumb zone on phones, then a quiet footer. `dev` holds
 * development-only shortcuts, shown in a small strip only when the page passes them.
 */
export function Screen({
  step,
  header,
  children,
  actions,
  dev,
  wide = false,
  prose = false,
}: {
  step?: 1 | 2 | 3 | 4 | undefined;
  header?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  dev?: ReactNode;
  /** Two-column room on larger screens (home, WhatsApp). */
  wide?: boolean;
  /** A comfortable reading measure (legal pages). */
  prose?: boolean;
}) {
  const column = wide
    ? "max-w-[440px] md:max-w-[960px]"
    : prose
      ? "max-w-[440px] md:max-w-[680px]"
      : "max-w-[440px]";
  return (
    <div className="flex min-h-dvh flex-col">
      <header className={`mx-auto w-full ${column} px-5 pt-3 md:pt-6`}>
        <div className="flex min-h-11 items-center justify-between gap-4">
          <Link href="/" className="-mx-1.5 rounded-md px-1.5 py-2" aria-label="Rift home">
            <Image src="/rift-logo.svg" alt="Rift" width={52} height={18} priority />
          </Link>
          {step ? (
            <span className="text-[13px] font-medium text-muted tabular-nums" aria-hidden>
              Step {step} of 4
            </span>
          ) : (
            header
          )}
        </div>
        {step && <Progress step={step} />}
      </header>
      <div className="flex flex-1 flex-col md:justify-center md:py-10">
        <main
          className={`rift-rise mx-auto flex w-full ${column} flex-1 flex-col px-5 pt-8 pb-6 md:flex-none md:pt-6`}
        >
          {children}
        </main>
        {actions && (
          <div
            className={`sticky bottom-0 z-10 mx-auto w-full ${column} bg-gradient-to-t from-white from-70% to-white/0 px-5 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] md:static md:bg-none md:pt-2 md:pb-0`}
          >
            {actions}
          </div>
        )}
      </div>
      {dev && <DevStrip className={column}>{dev}</DevStrip>}
      <Footer className={column} />
    </div>
  );
}

export function Progress({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <div
      className="mt-2 grid grid-cols-4 gap-1.5"
      role="img"
      aria-label={`Step ${step} of 4: ${STEP_LABELS[step]}`}
    >
      {[1, 2, 3, 4].map((n) => (
        <span
          key={n}
          aria-hidden
          className={`h-[3px] rounded-full transition-colors duration-300 ${n <= step ? "bg-brand" : "bg-mist"}`}
        />
      ))}
    </div>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="mb-3 text-[13px] font-medium text-brand">{children}</p>;
}

export function Title({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h1
      id={id}
      className="text-[28px] leading-[1.15] font-semibold tracking-[-0.03em] text-balance text-ink md:text-[32px]"
    >
      {children}
    </h1>
  );
}

export function Lead({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-[17px] leading-[1.55] text-pretty text-muted">{children}</p>;
}

export function Small({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`text-[15px] leading-relaxed text-muted ${className}`}>{children}</p>;
}

/** A calm inline message: `warn` for things to act on, `info` for neutral notes. */
export function Notice({
  children,
  tone = "warn",
  className = "",
  role = "status",
}: {
  children: ReactNode;
  tone?: "warn" | "info";
  className?: string;
  role?: "status" | "alert";
}) {
  return (
    <div
      role={role}
      className={`rounded-xl px-4 py-3 text-[15px] leading-relaxed ${tone === "warn" ? "bg-warn-bg text-warn" : "bg-subtle text-ink"} ${className}`}
    >
      {children}
    </div>
  );
}

/** A grouped list (settings-style): rows separated by hairlines inside one rounded card. */
export function Group({
  children,
  className = "",
  as: Tag = "div",
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "ul";
}) {
  return (
    <Tag
      className={`divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white shadow-[0_1px_2px_rgb(0_0_0/0.03)] ${className}`}
    >
      {children}
    </Tag>
  );
}

/** A 40 px tile holding a third-party or Rift logo (decorative; the row names it). */
export function LogoTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-line bg-white"
    >
      {children}
    </span>
  );
}

/** "✓ Connected" (and similar) status chip, readable without colour. */
export function StatusChip({
  tone = "ok",
  children,
}: {
  tone?: "ok" | "muted" | "warn";
  children: ReactNode;
}) {
  const tones = {
    ok: "bg-ok-bg text-ok",
    muted: "bg-subtle text-muted",
    warn: "bg-warn-bg text-warn",
  } as const;
  return (
    <span
      className={`inline-flex min-h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium whitespace-nowrap ${tones[tone]}`}
    >
      {children}
    </span>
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
    <ol className="space-y-3">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-[15px] leading-relaxed">
          <span
            aria-hidden
            className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-tint text-[13px] font-semibold text-brand tabular-nums"
          >
            {i + 1}
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ol>
  );
}

/** Pulsing dot + a live status line ("Waiting for your message…"). */
export function Waiting({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={`flex items-center gap-2.5 text-[14px] text-muted ${className}`}
      role="status"
      aria-live="polite"
    >
      <span aria-hidden className="relative flex size-2.5">
        <span className="rift-dot absolute inset-0 rounded-full bg-brand/40" />
        <span className="relative m-auto size-1.5 rounded-full bg-brand" />
      </span>
      {children}
    </p>
  );
}

/**
 * A WhatsApp-style chat preview (an illustration in a neutral frame, not WhatsApp's UI or
 * logo): Rift's header, then messages. `me` bubbles are outgoing.
 */
export function ChatPreview({
  subtitle,
  children,
  label,
  className = "",
}: {
  subtitle: string;
  children: ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <figure
      aria-label={label}
      className={`overflow-hidden rounded-[20px] border border-line bg-wa-wall shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-16px_rgb(0_0_0/0.18)] ${className}`}
    >
      <div className="flex items-center gap-3 border-b border-black/5 bg-white px-4 py-3">
        <span
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ink"
        >
          <Image src="/rift-mark-white.svg" alt="" width={18} height={18} />
        </span>
        <span className="min-w-0">
          <span className="block text-[15px] leading-tight font-semibold">Rift</span>
          <span className="block truncate text-[13px] leading-tight text-muted">{subtitle}</span>
        </span>
      </div>
      <div className="space-y-2 px-3 py-4">{children}</div>
    </figure>
  );
}

export function ChatBubble({
  from,
  time,
  children,
}: {
  from: "me" | "rift";
  time?: string;
  children: ReactNode;
}) {
  const me = from === "me";
  return (
    <div className={`flex ${me ? "justify-end" : "justify-start"}`}>
      <p
        className={`relative max-w-[85%] rounded-xl px-3 pt-2 pb-1.5 text-[15px] leading-snug text-ink shadow-[0_1px_0.5px_rgb(11_20_26/0.13)] ${
          me ? "rounded-tr-[4px] bg-wa-out" : "rounded-tl-[4px] bg-white"
        }`}
      >
        <span>{children}</span>
        {time && (
          <span
            aria-hidden
            className="float-right mt-1.5 ml-3 inline-flex translate-y-0.5 items-center gap-0.5 text-[11px] text-[#667781]"
          >
            {time}
            {me && <CheckCheck className="size-3.5 text-wa-tick" strokeWidth={2.25} />}
          </span>
        )}
      </p>
    </div>
  );
}

function DevStrip({ children, className }: { children: ReactNode; className: string }) {
  return (
    <aside
      aria-label="Development shortcuts"
      className={`mx-auto mt-8 w-full ${className} px-5 md:mt-0`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-line-strong px-3 py-2 text-[13px] text-muted">
        <span className="w-full font-mono text-[11px] font-medium tracking-wide uppercase">
          Development shortcuts
        </span>
        {children}
      </div>
    </aside>
  );
}

function Footer({ className }: { className: string }) {
  return (
    <footer
      className={`mx-auto w-full ${className} px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]`}
    >
      <nav aria-label="Legal" className="flex items-center gap-1 text-[13px] text-muted">
        <Link
          className="rounded px-1 py-2 underline-offset-4 hover:text-ink hover:underline"
          href="/privacy"
        >
          Privacy
        </Link>
        <span aria-hidden>·</span>
        <Link
          className="rounded px-1 py-2 underline-offset-4 hover:text-ink hover:underline"
          href="/terms"
        >
          Terms
        </Link>
      </nav>
    </footer>
  );
}

export function Loading() {
  return (
    <div className="mx-auto w-full max-w-[440px] px-5 pt-24" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="h-8 w-3/4 animate-pulse rounded-lg bg-subtle" />
      <div className="mt-4 h-4 w-full animate-pulse rounded bg-subtle" />
      <div className="mt-2 h-4 w-5/6 animate-pulse rounded bg-subtle" />
      <div className="mt-8 h-32 w-full animate-pulse rounded-2xl bg-subtle" />
      <div className="mt-8 h-12 w-full animate-pulse rounded-xl bg-subtle" />
    </div>
  );
}
