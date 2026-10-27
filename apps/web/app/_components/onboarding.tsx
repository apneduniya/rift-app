import type { ChatStyle } from "@rift/db";
import { Check } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import type { Pose } from "./otie";
import { PageHead } from "./page-head";
import { MemberAvatar, type StepInfo } from "./ui";

/**
 * Sign-up and the ways in, in the approved onboarding look (Shaurya's prototype `index.html`, the
 * launch film's 1920×1080 composition; integration doc §2.4, rows O1 to O10). Server rendered,
 * no inline styles or scripts; motion is the CSS in globals.css, which reduced motion ends at once.
 *
 * - **≥ 1100 px:** the form column on the left, and on the right the profile card that fills in
 *   as the person goes, with Otie on its disc and what Otie says. Architectural hairlines behind.
 * - **760 to 1099 px:** one column. Otie peeks in above the title with its line beside it, and
 *   the card becomes a summary strip under the form.
 * - **< 760 px:** the same, with the primary action pinned to the thumb zone (`actionsClass`).
 *
 * The card is rendered once and moved by grid areas, so its words are never on the page twice.
 */

/** The poses' heights at 400 px wide (public/otie/*.webp), as `otie.tsx` keeps them. */
const POSE_H: Record<Pose, number> = {
  wave: 474,
  think: 472,
  mail: 468,
  phone: 488,
  eyes: 614,
  school: 472,
  celebrate: 460,
  peek: 262,
  direct: 462,
  warm: 466,
  playful: 570,
};

const FLIP: Partial<Record<Pose, true>> = { school: true, warm: true };

/** The page title, its words rising in one by one; the accessible name is the plain title. */
export function FilmTitle({ children, className = "" }: { children: string; className?: string }) {
  const words = children.split(/\s+/).filter(Boolean);
  return (
    <h1
      id="page-title"
      tabIndex={-1}
      aria-label={children}
      className={`font-serif text-[40px] leading-[0.98] font-normal tracking-[-0.025em] text-balance text-ink focus:outline-none tab:text-[52px] desk:text-[60px] ${className}`}
    >
      <span aria-hidden className="otie-words">
        {words.map((w, i) => (
          <Fragment key={i}>
            {i > 0 ? " " : null}
            <span className="w">
              <span>{w}</span>
            </span>
          </Fragment>
        ))}
      </span>
    </h1>
  );
}

function PoseImage({
  pose,
  className = "",
  place = "top-0 desk:top-auto desk:bottom-0",
}: {
  pose: Pose;
  className?: string;
  /** Phones show Otie from the top (it peeks); the wide column stands it on the disc. */
  place?: string;
}) {
  return (
    <Image
      src={`/otie/otie-${pose}.webp`}
      alt=""
      width={400}
      height={POSE_H[pose]}
      priority
      unoptimized
      className={`otie-rise absolute ${place} left-1/2 h-auto w-full max-w-none -translate-x-1/2 ${FLIP[pose] ? "-scale-x-100" : ""} ${className}`}
    />
  );
}

/**
 * How Otie talks, chosen on the personality step: the pose and the line follow the checked
 * `style` radio, and the disc takes the checked `colour` (CSS `:has()`, no script). The classes
 * are written out in full so Tailwind finds them.
 */
const TALK_SHOW: Record<ChatStyle, string> = {
  direct: "group-has-[[value=direct]:checked]/film:block",
  warm: "group-has-[[value=warm]:checked]/film:block",
  playful: "group-has-[[value=playful]:checked]/film:block",
  study_buddy: "group-has-[[value=study_buddy]:checked]/film:block",
};
const TALK_POSE: Record<ChatStyle, Pose> = {
  direct: "direct",
  warm: "warm",
  playful: "playful",
  study_buddy: "school",
};
const DISC_COLOUR =
  "group-has-[[value=sky]:checked]/film:bg-member-sky group-has-[[value=teal]:checked]/film:bg-member-teal group-has-[[value=gold]:checked]/film:bg-member-gold group-has-[[value=plum]:checked]/film:bg-member-plum group-has-[[value=coral]:checked]/film:bg-member-coral group-has-[[value=sage]:checked]/film:bg-member-sage group-has-[[value=cinnamon]:checked]/film:bg-member-cinnamon group-has-[[value=rose]:checked]/film:bg-member-rose";

/** What Otie says (`talk`: one line per style, shown for the checked style). */
function Says({
  line,
  talk,
}: {
  line: string | null | undefined;
  talk: Partial<Record<ChatStyle, string>> | undefined;
}) {
  if (talk)
    return (
      <p className="otie-bubble otie-pop text-[15px] desk:text-[17px]">
        {(Object.entries(talk) as Array<[ChatStyle, string]>).map(([style, text]) => (
          <span key={style} className={`hidden ${TALK_SHOW[style]}`}>
            {text}
          </span>
        ))}
      </p>
    );
  if (!line) return null;
  return (
    <p className="otie-bubble otie-pop text-[15px] desk:text-[17px]" role="status">
      {line}
    </p>
  );
}

export function StartFrame({
  step,
  exit = false,
  pose,
  line,
  talk,
  card,
  dev,
  children,
}: {
  /** Where this screen is in sign-up ("2 of 9", from `stepNumber`); none outside sign-up. */
  step?: StepInfo | undefined;
  /** Signed in: "Finish later" signs out; signing in again resumes at this step. */
  exit?: boolean;
  pose: Pose;
  /** What Otie says beside it. */
  line?: string | null;
  /** On the personality step: Otie's sample line per style; pose and disc follow the form. */
  talk?: Partial<Record<ChatStyle, string>>;
  /** The profile card filling in (`StartCard`), or nothing. */
  card?: ReactNode;
  /** Development-only shortcuts. */
  dev?: ReactNode;
  children: ReactNode;
}) {
  const otie = talk ? (
    (Object.keys(talk) as ChatStyle[]).map((s) => (
      <PoseImage key={s} pose={TALK_POSE[s]} className={`hidden ${TALK_SHOW[s]}`} />
    ))
  ) : (
    <PoseImage pose={pose} />
  );
  return (
    <div className="group/film relative flex min-h-dvh flex-col overflow-x-clip">
      <a className="otie-skip" href="#main">
        Skip to content
      </a>
      {/* The film's architectural lines (wide screens only). */}
      <div aria-hidden className="pointer-events-none absolute inset-0 hidden desk:block">
        <span className="otie-rule-y absolute inset-y-0 left-[5%] w-px bg-hairline" />
        <span className="otie-rule-y absolute inset-y-0 left-[53%] w-px bg-hairline" />
        <span className="otie-rule-y absolute inset-y-0 right-[5%] w-px bg-hairline" />
        <span className="otie-rule-x absolute inset-x-0 top-[72px] h-px bg-hairline" />
      </div>

      <header className="relative z-10 flex min-h-16 items-center gap-4 px-5 tab:min-h-[72px] tab:px-8 desk:px-[calc(5%+40px)]">
        <Link
          href="/"
          className="-mx-1.5 inline-flex min-h-11 items-center rounded-md px-1.5"
          aria-label="Otie home"
        >
          <Image src="/brand/otie-wordmark.svg" alt="Otie" width={66} height={25} priority />
        </Link>
        {step ? (
          <div className="ml-auto flex items-center gap-3 desk:mr-auto desk:ml-[calc(48%-260px)]">
            <progress
              value={step.n}
              max={step.of}
              aria-label={`Step ${step.n} of ${step.of}`}
              className="hidden h-1 w-[120px] appearance-none overflow-hidden rounded-full bg-mist tab:block desk:w-[180px] [&::-moz-progress-bar]:bg-sky [&::-webkit-progress-bar]:bg-mist [&::-webkit-progress-value]:bg-sky [&::-webkit-progress-value]:transition-[width] [&::-webkit-progress-value]:duration-500"
            />
            <span aria-hidden className="text-[13px] font-medium text-ink-2 tabular-nums">
              {step.n} of {step.of}
            </span>
          </div>
        ) : null}
        {exit ? (
          <form action="/api/auth/signout" method="post" className={step ? "" : "ml-auto"}>
            <button
              className="min-h-11 rounded-md px-1 text-[14px] font-medium text-sky-ink underline underline-offset-[3px] hover:text-ink"
              title="Your steps so far are saved. Sign in again to carry on here."
            >
              Finish later
            </button>
          </form>
        ) : null}
      </header>

      <div className="relative z-[1] grid flex-1 grid-cols-1 [grid-template-areas:'otie'_'main'_'card'] desk:grid-cols-[minmax(0,53fr)_minmax(0,47fr)] desk:grid-rows-[auto_minmax(0,1fr)] desk:[grid-template-areas:'main_card'_'main_otie']">
        {/* Otie and what it says: a row above the title, or the right column's lower half. */}
        <div
          aria-live="polite"
          className="flex min-w-0 items-end justify-end gap-2 border-b border-hairline px-5 pt-2 [grid-area:otie] tab:px-8 desk:relative desk:min-h-[420px] desk:items-start desk:justify-start desk:border-0 desk:px-0"
        >
          <div className="relative z-[2] mb-6 min-w-0 flex-1 tab:max-w-[360px] desk:absolute desk:bottom-[min(440px,62%)] desk:left-[8%] desk:mb-0 desk:w-[300px] desk:max-w-none desk:flex-none">
            <Says line={line} talk={talk} />
          </div>
          <span
            aria-hidden
            className="relative h-[112px] w-[118px] shrink-0 overflow-hidden tab:h-[150px] tab:w-[160px] desk:absolute desk:right-[9%] desk:bottom-[6%] desk:h-[min(460px,60vh)] desk:w-[min(380px,26vw)] desk:overflow-visible"
          >
            <span
              className={`absolute bottom-0 left-1/2 hidden aspect-square w-[105%] -translate-x-1/2 rounded-full bg-[#e7e4de] transition-colors duration-300 desk:block ${talk ? DISC_COLOUR : ""}`}
            />
            <span className="absolute inset-x-0 top-1 bottom-auto block h-full desk:top-0">
              {otie}
            </span>
          </span>
        </div>

        <main
          id="main"
          tabIndex={-1}
          className="flex min-w-0 flex-col px-5 pt-6 pb-6 [grid-area:main] focus:outline-none tab:px-8 desk:px-[6%] desk:pt-14 desk:pb-16"
        >
          <div className="mx-auto flex w-full max-w-[460px] flex-1 flex-col desk:flex-none">
            {children}
          </div>
        </main>

        {card ? (
          <div className="px-5 pb-8 [grid-area:card] tab:px-8 desk:px-[6%] desk:pt-20 desk:pb-0">
            {card}
          </div>
        ) : null}
      </div>

      {dev ? (
        <aside aria-label="Development shortcuts" className="relative z-[2] px-5 pb-6 tab:px-8">
          <div className="mx-auto flex max-w-[460px] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-line-strong px-3 py-2 text-[13px] text-muted">
            <span className="w-full font-mono text-[11px] font-medium tracking-wide uppercase">
              Development shortcuts
            </span>
            {dev}
          </div>
        </aside>
      ) : null}
    </div>
  );
}

/** The serif title and the line under it, centred on wide screens as in the film. */
export function FilmHead({ title, sub }: { title: string; sub?: ReactNode }) {
  return (
    <div className="desk:text-center">
      <FilmTitle>{title}</FilmTitle>
      {sub ? (
        <p className="mt-3 text-[17px] leading-[1.45] text-pretty text-ink-2 desk:mt-4 desk:text-[18px]">
          {sub}
        </p>
      ) : null}
    </div>
  );
}

export interface CardRow {
  label: string;
  sub?: string | null;
  /** Shown on the right: a check (done) or a value. */
  value?: ReactNode;
  done?: boolean;
}

/**
 * The profile card filling in as the person goes (prototype `#pcard`, row O8): who they are,
 * then one row per thing set up. A glass card in the right column on wide screens; a strip of
 * pills under the form on narrower ones. `null` person: the signed-out skeleton.
 */
export function StartCard({
  person,
  rows = [],
}: {
  person: { name: string; email: string | null; colour: string | null } | null;
  rows?: CardRow[];
}) {
  return (
    <section
      aria-label={person ? "Your Otie so far" : undefined}
      aria-hidden={person ? undefined : true}
      className={`otie-in min-w-0 rounded-[20px] ${person ? "" : "hidden desk:block"} border border-white/95 bg-white/85 p-4 shadow-float backdrop-blur-lg desk:max-w-[400px] desk:p-6 desk:pb-3`}
    >
      <div className="flex items-center gap-3.5">
        {person ? (
          <MemberAvatar name={person.name} colour={person.colour} size="lg" />
        ) : (
          <span className="size-14 shrink-0 rounded-full border-[3px] border-white bg-[#cfcbc4]" />
        )}
        <div className="min-w-0 flex-1">
          {person ? (
            <>
              <p className="truncate text-[20px] leading-tight font-bold tracking-[-0.01em] desk:text-[22px]">
                {person.name}
              </p>
              {person.email ? (
                <p className="truncate text-[14px] text-muted">{person.email}</p>
              ) : null}
            </>
          ) : (
            <>
              <span className="block h-3 w-40 max-w-full rounded-md bg-[#e7e5e0]" />
              <span className="mt-2.5 block h-3 w-28 rounded-md bg-[#e7e5e0]" />
            </>
          )}
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-2 desk:mt-3 desk:block">
          {rows.map((r) => (
            <li
              key={r.label}
              className="inline-flex min-h-8 items-center gap-2 rounded-full border border-line bg-white px-3 text-[14px] desk:flex desk:min-h-[46px] desk:rounded-none desk:border-0 desk:border-t desk:border-line desk:bg-transparent desk:px-0 desk:text-[16px]"
            >
              <b className="font-semibold">{r.label}</b>
              {r.sub ? <span className="text-ink-2">· {r.sub}</span> : null}
              {r.value ? (
                <span className="ml-auto flex items-center gap-1.5 pl-2 text-[14px] font-semibold text-ink">
                  {r.value}
                </span>
              ) : null}
              {r.done ? (
                <span className="ml-auto grid size-5 shrink-0 place-items-center rounded-full bg-sky text-white">
                  <Check aria-hidden className="size-3" strokeWidth={3} />
                  <span className="sr-only">done</span>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * A gate card (prototype `portal.html#/signin`, rows G1 and G6): the page head with Otie, then
 * one glass card. For the ways in that need no session (sign in, an invite, after leaving).
 */
export function GatePage({
  eyebrow,
  title,
  sub,
  pose,
  line,
  children,
}: {
  eyebrow?: ReactNode;
  title: string;
  sub?: ReactNode;
  pose: Pose;
  line?: string | null;
  children: ReactNode;
}) {
  return (
    <GateFrame>
      <PageHead eyebrow={eyebrow} title={title} sub={sub} pose={pose} line={line ?? null} />
      <section className="otie-in mt-6 max-w-[520px] tab:mt-8">
        <div className="rounded-card border border-white/95 bg-white/85 p-5 shadow-float backdrop-blur-lg tab:p-6">
          {children}
        </div>
      </section>
    </GateFrame>
  );
}

/**
 * A gate card whose own content carries the title (a form that changes its heading between
 * steps, like the emailed code): Otie above one glass card, on the gate's page frame.
 */
export function GateCard({ pose, children }: { pose: Pose; children: ReactNode }) {
  return (
    <GateFrame>
      <div className="mx-auto max-w-[520px] pt-6 tab:pt-12">
        <span aria-hidden className="relative mx-auto block h-[150px] w-[150px] overflow-hidden">
          <PoseImage pose={pose} place="top-2" />
        </span>
        <section className="otie-in -mt-2">
          <div className="flex flex-col rounded-card border border-white/95 bg-white/85 p-5 shadow-float backdrop-blur-lg tab:p-6">
            {children}
          </div>
        </section>
      </div>
    </GateFrame>
  );
}

function GateFrame({ children }: { children: ReactNode }) {
  return (
    <div className="otie-app">
      <a className="otie-skip" href="#main">
        Skip to content
      </a>
      <aside className="otie-side" aria-label="Otie">
        <Link href="/" className="otie-brand" aria-label="Otie home">
          <Image src="/brand/otie-wordmark.svg" alt="" width={79} height={30} priority />
        </Link>
      </aside>
      <header className="otie-topbar">
        <Link href="/" className="otie-brand" aria-label="Otie home">
          <Image src="/brand/otie-wordmark.svg" alt="" width={66} height={25} priority />
        </Link>
      </header>
      <main id="main" tabIndex={-1} className="otie-main">
        <span aria-hidden className="otie-rule-l otie-rule-y" />
        <span aria-hidden className="otie-rule-r otie-rule-y" />
        {children}
      </main>
    </div>
  );
}
