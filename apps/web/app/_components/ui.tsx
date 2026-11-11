import { CheckCheck } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/**
 * The portal's building blocks, in the approved Otie UI (ADR-0011 amendment; tokens in
 * globals.css): black primary buttons, white cards with an 18 px radius, serif titles, chips.
 * One job per screen, one heading, one primary button in the thumb zone on phones.
 *
 * Spacing is on a 4 px grid; type: serif titles, 17 px lead, 15 px body, 13 px fine print.
 * New components use no `style` attributes: dynamic values are classes or data attributes.
 */

const press =
  "transition-[background-color,border-color,color,transform,box-shadow] duration-150 ease-(--ease-out-strong) active:scale-[0.98] disabled:cursor-not-allowed disabled:active:scale-100";

export const buttonClass = {
  /** Black, full width in forms (prototype `.b.dark`). */
  primary: `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-control bg-brand px-5 text-[15px] font-semibold text-white hover:bg-brand-hover disabled:bg-mist disabled:text-muted ${press}`,
  /** White with a hairline (prototype `.b.ghost`). */
  secondary: `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-control border border-line-strong bg-white px-5 text-[15px] font-semibold text-ink hover:bg-subtle disabled:opacity-45 ${press}`,
  /** A destructive confirm ("Remove and delete"). */
  danger: `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-control bg-danger px-5 text-[15px] font-semibold text-white hover:bg-danger-hover disabled:opacity-45 ${press}`,
  quiet:
    "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-small px-3 text-[15px] font-semibold text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink",
  /** Compact trailing action in a row ("Connect"), prototype `.b.ghost.sm`. */
  small: `relative inline-flex min-h-9 max-w-full shrink-0 text-center wrap-anywhere items-center justify-center gap-1.5 rounded-small border border-line-strong bg-white px-3.5 text-[14px] font-semibold text-ink hover:bg-subtle disabled:opacity-45 after:absolute after:-inset-1 after:content-[''] ${press}`,
  /** Compact black action ("Yes, send" on a card), prototype `.b.dark.sm`. */
  smallDark: `relative inline-flex min-h-9 max-w-full shrink-0 text-center wrap-anywhere items-center justify-center gap-1.5 rounded-small bg-brand px-3.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-45 after:absolute after:-inset-1 after:content-[''] ${press}`,
  /** Compact destructive action (a confirm dialog's "Remove"), prototype `.b.danger`. */
  smallDanger: `relative inline-flex min-h-11 max-w-full shrink-0 text-center wrap-anywhere items-center justify-center gap-1.5 rounded-control bg-danger px-4 text-[15px] font-semibold text-white hover:bg-danger-hover disabled:opacity-45 ${press}`,
  /** A text link that looks like one (prototype `.b.link`); `otie-hit` makes its tap area 44 px. */
  link: "otie-hit inline-flex min-h-9 items-center gap-1 rounded-md px-0.5 text-[14px] font-semibold text-sky-ink underline-offset-[3px] hover:underline",
} as const;

export const inputClass =
  "block min-h-12 w-full rounded-control border border-line bg-white px-3.5 text-base text-ink transition-[border-color,outline-color] duration-150 placeholder:text-placeholder hover:border-line-strong focus:border-transparent focus:outline-2 focus:-outline-offset-1 focus:outline-focus aria-invalid:border-danger disabled:bg-subtle";

export const labelClass = "block text-[14px] font-semibold text-ink-2";

/**
 * The action area inside a form or main column: pinned to the bottom (thumb zone) on phones,
 * in normal flow after the content on larger screens. Inside the app shell it sits above the
 * phone tab bar (`.otie-actions` in globals.css).
 */
export const actionsClass =
  "otie-actions sticky bottom-0 z-10 -mx-5 mt-auto bg-gradient-to-t from-paper from-70% to-paper/0 px-5 pt-8 pb-[max(1rem,env(safe-area-inset-bottom))] md:static md:mx-0 md:bg-none md:px-0 md:pt-10 md:pb-0";

/** Where this screen is in sign-up ("2 of 9"); see lib/steps.ts. */
export interface StepInfo {
  n: number;
  of: number;
}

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
  step?: StepInfo | undefined;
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
          <Link
            href="/"
            className="-mx-1.5 inline-flex min-h-11 items-center rounded-md px-1.5"
            aria-label="Otie home"
          >
            <Image src="/brand/otie-wordmark.svg" alt="Otie" width={66} height={25} priority />
          </Link>
          {step ? (
            <span className="text-[13px] font-medium text-muted tabular-nums" aria-hidden>
              {step.n} of {step.of}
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
            className={`otie-actions sticky bottom-0 z-10 mx-auto w-full ${column} bg-gradient-to-t from-paper from-70% to-paper/0 px-5 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] md:static md:bg-none md:pt-2 md:pb-0`}
          >
            {actions}
          </div>
        )}
      </div>
      {dev && <DevStrip className={column}>{dev}</DevStrip>}
    </div>
  );
}

export function Progress({ step }: { step: StepInfo }) {
  return (
    <div className="mt-2 flex gap-1.5" role="img" aria-label={`Step ${step.n} of ${step.of}`}>
      {Array.from({ length: step.of }, (_, i) => i + 1).map((n) => (
        <span
          key={n}
          aria-hidden
          className={`h-[3px] min-w-0 flex-1 rounded-full transition-colors duration-300 ${n <= step.n ? "bg-sky" : "bg-mist"}`}
        />
      ))}
    </div>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="mb-2.5 text-[13px] font-semibold text-muted">{children}</p>;
}

export function Title({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h1
      id={id}
      className="font-serif text-[40px] leading-none font-normal tracking-[-0.025em] text-balance text-ink md:text-[48px]"
    >
      {children}
    </h1>
  );
}

export function Lead({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-[17px] leading-[1.5] text-pretty text-ink-2">{children}</p>;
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
      className={`rounded-2xl border px-4.5 py-3.5 text-[15px] leading-relaxed ${tone === "warn" ? "border-[#f3ddc2] bg-warn-bg text-warn" : "border-[#cdebfa] bg-sky-sel text-[#0b4a6e]"} ${className}`}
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
      className={`divide-y divide-line overflow-hidden rounded-card border border-line bg-white shadow-card ${className}`}
    >
      {children}
    </Tag>
  );
}

/** A 40 px tile holding a third-party or Otie logo (decorative; the row names it). */
export function LogoTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="flex size-10 shrink-0 items-center justify-center gap-0.5 rounded-[10px] border border-line bg-white"
    >
      {children}
    </span>
  );
}

/**
 * A status pill ("Connected", "Waiting", "Late"), readable without colour: the words carry the
 * meaning, the tone only helps (prototype `.chip`).
 */
export function StatusChip({
  tone = "ok",
  children,
}: {
  tone?: "ok" | "muted" | "warn" | "bad" | "sky" | "line";
  children: ReactNode;
}) {
  const tones = {
    ok: "bg-ok-bg text-ok",
    muted: "bg-[#efede8] text-ink-2",
    warn: "bg-warn-bg text-warn",
    bad: "bg-bad-bg text-danger",
    sky: "bg-sky-bg text-sky-ink",
    line: "border border-line bg-white text-ink-2",
  } as const;
  return (
    <span
      className={`inline-flex min-h-[26px] shrink-0 items-center gap-1.5 rounded-[13px] px-2.5 py-0.5 text-[13px] leading-tight font-semibold whitespace-nowrap ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export const StatusPill = StatusChip;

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
            className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-sky-bg text-[13px] font-semibold text-sky-ink tabular-nums"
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
        <span className="rift-dot absolute inset-0 rounded-full bg-sky/40" />
        <span className="relative m-auto size-1.5 rounded-full bg-sky-ink" />
      </span>
      {children}
    </p>
  );
}

/**
 * A WhatsApp-style chat preview (an illustration in a neutral frame, not WhatsApp's UI or
 * logo): Otie's header, then messages. `me` bubbles are outgoing.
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
        <Image
          src="/brand/otie-avatar.svg"
          alt=""
          width={36}
          height={36}
          className="size-9 shrink-0 rounded-full"
        />
        <span className="min-w-0">
          <span className="block text-[15px] leading-tight font-semibold">Otie</span>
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
  from: "me" | "otie";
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

export function Loading() {
  return (
    <div className="mx-auto w-full max-w-[440px] px-5 pt-24" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="h-10 w-3/4 animate-pulse rounded-lg bg-mist" />
      <div className="mt-4 h-4 w-full animate-pulse rounded bg-mist" />
      <div className="mt-2 h-4 w-5/6 animate-pulse rounded bg-mist" />
      <div className="mt-8 h-32 w-full animate-pulse rounded-card bg-mist" />
      <div className="mt-8 h-12 w-full animate-pulse rounded-control bg-mist" />
    </div>
  );
}

/**
 * Member colours (`MEMBER_COLOURS` in @rift/db), as Tailwind classes: `bg` the fill, `on` the
 * initial on that fill (white or ink, whichever is AA), `text` a darker shade for coloured text
 * (AA on white and on the canvas). Restyled to the approved UI (ADR-0011 amendment).
 */
export const memberColourClass: Record<string, { bg: string; on: string; text: string }> = {
  cinnamon: {
    bg: "bg-member-cinnamon",
    on: "text-member-cinnamon-on",
    text: "text-member-cinnamon-text",
  },
  sage: { bg: "bg-member-sage", on: "text-member-sage-on", text: "text-member-sage-text" },
  coral: { bg: "bg-member-coral", on: "text-member-coral-on", text: "text-member-coral-text" },
  plum: { bg: "bg-member-plum", on: "text-member-plum-on", text: "text-member-plum-text" },
  sky: { bg: "bg-member-sky", on: "text-member-sky-on", text: "text-member-sky-text" },
  teal: { bg: "bg-member-teal", on: "text-member-teal-on", text: "text-member-teal-text" },
  gold: { bg: "bg-member-gold", on: "text-member-gold-on", text: "text-member-gold-text" },
  rose: { bg: "bg-member-rose", on: "text-member-rose-on", text: "text-member-rose-text" },
};

/** A member's initial in their colour (decorative; the row names them). */
export function MemberAvatar({
  name,
  colour,
  size = "md",
}: {
  name: string;
  colour: string | null;
  size?: "sm" | "md" | "lg";
}) {
  const c = colour ? memberColourClass[colour] : undefined;
  const sizes = {
    sm: "size-6 border-[1.5px] text-[11px]",
    md: "size-8 border-2 text-[13px]",
    lg: "size-14 border-[3px] text-[22px]",
  } as const;
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full border-white leading-none font-bold ${c ? `${c.bg} ${c.on}` : "bg-member-none text-white"} ${sizes[size]}`}
    >
      {name.trim().slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}

/**
 * A card (prototype `.panel`): an optional title row with a quiet meta on the right, then the
 * body. `flush` drops the body padding for edge-to-edge rows; `glass` is the translucent variant.
 */
export function Card({
  title,
  meta,
  children,
  flush = false,
  glass = false,
  className = "",
  id,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  glass?: boolean;
  className?: string;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section
      id={id}
      aria-labelledby={title ? headingId : undefined}
      className={`min-w-0 rounded-card border ${glass ? "border-white/95 bg-white/85 shadow-float backdrop-blur-lg" : "border-line bg-white shadow-card"} ${className}`}
    >
      {title ? (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-5.5 pt-4.5">
          <h2 id={headingId} className="text-[16px] font-semibold tracking-[-0.005em]">
            {title}
          </h2>
          {meta ? <span className="ml-auto text-right text-[13px] text-muted">{meta}</span> : null}
        </div>
      ) : null}
      <div className={flush ? "py-2" : `px-5.5 pb-5 ${title ? "pt-3.5" : "pt-5"}`}>{children}</div>
    </section>
  );
}

/** An empty state (prototype `.empty`): a serif line, a sentence, and maybe one action. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-2.5 py-2">
      <h3 className="font-serif text-[30px] leading-[1.05] font-normal">{title}</h3>
      {children ? <p className="max-w-[460px] text-ink-2">{children}</p> : null}
      {action}
    </div>
  );
}

/** A banner (prototype `.banner`): a bold line, a sentence, and an optional action. */
export function Banner({
  tone = "warn",
  title,
  children,
  action,
}: {
  tone?: "warn" | "sky" | "bad";
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const tones = {
    warn: "border-[#f3ddc2] bg-warn-bg text-[#5c2e07]",
    sky: "border-[#cdebfa] bg-sky-sel text-[#0b4a6e]",
    bad: "border-[#f4cfca] bg-bad-bg text-[#7a1a12]",
  } as const;
  return (
    <div
      role="status"
      className={`flex flex-wrap items-center gap-3.5 rounded-2xl border px-4.5 py-3.5 ${tones[tone]}`}
    >
      <span className="min-w-0 flex-[1_1_220px]">
        <b className="block text-[15px]">{title}</b>
        {children ? <span className="text-[14px] opacity-90">{children}</span> : null}
      </span>
      {action}
    </div>
  );
}

/** A loading block (prototype `.skel`), for Suspense fallbacks inside a card. */
export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <span aria-hidden className={`block animate-pulse rounded-[10px] bg-mist ${className}`} />;
}
