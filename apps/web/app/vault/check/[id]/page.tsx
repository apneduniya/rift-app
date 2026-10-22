import type { ChatStyle } from "@rift/db";
import { Landmark } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import { userTimeZone } from "@/lib/activity";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { returnPage } from "@/lib/names";
import { getProgress } from "@/lib/onboarding";
import { loadShell } from "@/lib/shell";
import { currentStep } from "@/lib/steps";
import { type CheckPage as Check, loadCheck } from "@/lib/vault";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../../../_components/app-shell";
import { type Pose, say } from "../../../_components/otie";
import { PageHead } from "../../../_components/page-head";
import {
  Banner,
  ButtonLink,
  buttonClass,
  Card,
  Eyebrow,
  inputClass,
  labelClass,
  Lead,
  Screen,
  Skeleton,
  StatusChip,
  Title,
} from "../../../_components/ui";
import { AutoRefresh } from "./auto-refresh";

export const metadata: Metadata = { title: "Login check", robots: { index: false, follow: false } };

/**
 * A login check (Flow E1) in the approved Otie UI (WP7, prototype `COMP.check`): a school portal
 * asked for Singpass or a one-time code while Otie was reading it. Only the parent who saved the
 * login (the database checks) sees this. Singpass: they approve in the Singpass app and the read
 * carries on by itself; this page reloads until it's done. A code: they type it here, and it goes
 * straight to the vault service, which hands it to that read once. States are only waiting, done
 * and expired; there is no retry button (Otie asks again in chat when it next needs a read).
 */
export default function CheckPage({ params, searchParams }: PageProps<"/vault/check/[id]">) {
  return (
    <Suspense fallback={<CheckLoading />}>
      <CheckView params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function CheckLoading() {
  return (
    <div className="mx-auto max-w-[600px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-2/3" />
      <Skeleton className="mt-12 h-72 w-full rounded-card" />
    </div>
  );
}

interface Head {
  eyebrow?: string;
  title: string;
  sub: string;
  pose: Pose;
  line?: string | null;
}

const STEP_NAME = { singpass: "Singpass check", code: "one-time code", captcha: "puzzle" } as const;

async function CheckView({
  params,
  searchParams,
}: {
  params: PageProps<"/vault/check/[id]">["params"];
  searchParams: PageProps<"/vault/check/[id]">["searchParams"];
}) {
  const { id } = await params;
  const q = await searchParams;
  const userId = await currentUserId();
  if (!userId) {
    const next = returnPage(`vault-check-${id}`);
    redirect(next ? `/signin?next=${next}` : "/signin");
  }
  const now = new Date();
  const [page, progress, timeZone] = await Promise.all([
    /^[0-9a-f-]{36}$/.test(id) ? loadCheck(db(), userId, id) : { kind: "missing" as const },
    getProgress(db(), userId),
    userTimeZone(db(), userId),
  ]);
  // A check can come while a parent is still signing up (the sign-in check after saving a login
  // on /start/school): the app shell only for someone who has finished.
  const member =
    progress && progress.status !== "deleted" && currentStep(progress) === "done" ? progress : null;
  const shell = member ? await loadShell(db(), member, now) : null;
  const { head, body } = view(page, shell?.style ?? null, q, timeZone, now);

  if (!shell)
    return (
      <Screen>
        {head.eyebrow ? <Eyebrow>{head.eyebrow}</Eyebrow> : null}
        <Title>{head.title}</Title>
        <Lead>{head.sub}</Lead>
        <div className="mt-6">{body}</div>
      </Screen>
    );
  return (
    <AppShell shell={shell} current="vault">
      <PageHead
        eyebrow={head.eyebrow}
        title={head.title}
        sub={head.sub}
        pose={head.pose}
        line={head.line ?? null}
      />
      <div className="otie-page">
        <div className="otie-in mx-auto w-full max-w-[600px]">{body}</div>
      </div>
    </AppShell>
  );
}

function view(
  page: Check,
  style: ChatStyle | null,
  q: Record<string, string | string[] | undefined>,
  timeZone: string,
  now: Date,
): { head: Head; body: ReactNode } {
  if (page.kind === "missing")
    return {
      head: {
        title: "This login check isn't yours",
        sub: "Only the parent Otie sent it to, or the one who saved the login, can open it, signed in as themselves.",
        pose: "think",
      },
      body: (
        <Card glass>
          <Banner
            tone="sky"
            title="Otie sends a login check to one parent: who saved the login, or who asked for the read."
          >
            If it&rsquo;s yours, sign in as yourself and open the link from your chat again.
          </Banner>
        </Card>
      ),
    };

  const { check, codeForm, schoolKey } = page;
  const child = check.memberName.trim().split(/\s+/)[0] || check.memberName;
  const step = STEP_NAME[check.kind];
  const sub = `${check.label} wants a ${step} on ${child}'s account before Otie can read it.`;
  const eyebrow = `Login check · ${check.label}`;
  const site = (status: ReactNode) => (
    <div className="flex items-center gap-3.5">
      <span
        aria-hidden
        className="grid size-12 shrink-0 place-items-center rounded-[14px] bg-[#efede8] text-ink-2"
      >
        <Landmark className="size-5" strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p className="font-semibold">
          {check.label} · {child}
        </p>
        <p className="text-[13px] text-muted">{step[0]?.toUpperCase() + step.slice(1)}</p>
      </div>
      <span className="ml-auto">{status}</span>
    </div>
  );
  const first =
    check.kind === "singpass"
      ? "Approve it in the Singpass app on your phone"
      : check.kind === "code"
        ? "Type the code the school sent to your phone"
        : "Sign in on the portal yourself";
  const steps = (state: "waiting" | "done" | "expired") => (
    <Steps
      items={[
        [first, state === "done" ? "ok" : state === "waiting" ? "on" : ""],
        [`Otie reads ${child}'s ${check.label}`, state === "done" ? "ok" : ""],
        ...(schoolKey
          ? ([[`${child}'s School page updates`, state === "done" ? "ok" : ""]] as const)
          : []),
      ]}
    />
  );

  if (check.state === "done")
    return {
      head: {
        eyebrow,
        title: "All done",
        sub: `Otie carried on reading ${child}'s ${check.label}.`,
        pose: "celebrate",
        line: say(style, {
          direct: "Done. Reading it now.",
          warm: `All done. I'm reading ${child}'s ${check.label} now.`,
          playful: "Done. Off I go.",
        }),
      },
      body: (
        <Card glass>
          {site(<StatusChip tone="ok">Done</StatusChip>)}
          {steps("done")}
          {schoolKey ? (
            <ButtonLink href={`/p/school/${schoolKey}`} className="mt-6">
              Open {child}&rsquo;s School page
            </ButtonLink>
          ) : null}
        </Card>
      ),
    };

  if (check.state === "expired")
    return {
      head: {
        eyebrow,
        title: "This check expired",
        sub,
        pose: "think",
      },
      body: (
        <Card glass>
          {site(<StatusChip tone="warn">Expired</StatusChip>)}
          {steps("expired")}
          {/* Ported wording (integration doc §6.1, #24): no "Ask Otie to try again" button. */}
          <p className="mt-6 text-[14px] text-ink-2">
            Ask Otie again in your chat when you&rsquo;re ready, and it will try {child}&rsquo;s{" "}
            {check.label} once more. Until then the School page keeps {child}&rsquo;s last read.
          </p>
        </Card>
      ),
    };

  const until = formatWhen(check.expiresAt, timeZone, now);
  return {
    head: {
      eyebrow,
      title: "One step needs you",
      sub,
      pose: "eyes",
      line:
        check.kind === "singpass"
          ? say(style, {
              direct: "One tap in Singpass.",
              warm: "This takes one tap in Singpass on your phone. I wait here.",
              playful: "One tap. I promise not to look.",
            })
          : check.kind === "code"
            ? say(style, {
                direct: "Type the code here.",
                warm: "Type the code from your phone here, and I'll take it from there.",
                playful: "Code, please. I'll do the rest.",
              })
            : null,
    },
    body: (
      <Card glass>
        <AutoRefresh />
        {site(<StatusChip tone="sky">Waiting for you</StatusChip>)}
        {steps("waiting")}
        <div className="mt-6">
          {check.kind === "singpass" ? (
            // Ported wording (§6.1, #23): no "Open Singpass" button; the page reloads itself.
            <p className="text-[13px] text-muted" role="status">
              Open the Singpass app on your phone and approve the request. This page updates by
              itself when it&rsquo;s done. Otie never sees your Singpass details. This check stays
              open until {until}.
            </p>
          ) : check.kind === "code" ? (
            <>
              {q["sent"] === "1" && (
                <div className="mb-4">
                  <Banner tone="sky" title="Sent.">
                    Otie is typing it in now.
                  </Banner>
                </div>
              )}
              {q["error"] === "code" && (
                <div className="mb-4">
                  <Banner tone="bad" title="That doesn't look like a code.">
                    Type just the digits.
                  </Banner>
                </div>
              )}
              {codeForm ? (
                // Posts to the vault service, not to this portal (ADR-0025): unchanged form.
                <form
                  method="post"
                  action={codeForm.action}
                  className="space-y-4"
                  autoComplete="off"
                >
                  <input type="hidden" name="token" value={codeForm.token} />
                  <label className={labelClass}>
                    Code
                    <input
                      name="code"
                      required
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={12}
                      className={`${inputClass} mt-2`}
                    />
                  </label>
                  <button className={buttonClass.primary}>Send code</button>
                </form>
              ) : (
                <Banner title="Typing codes isn't set up on this server." />
              )}
              <p className="mt-3 text-[13px] text-muted">
                It goes to this read only, once. This check stays open until {until}.
              </p>
            </>
          ) : (
            <p className="text-[14px] text-ink-2">
              The portal asked for a puzzle Otie can&rsquo;t do. Sign in on the portal yourself.
            </p>
          )}
          <p className="mt-3 text-[13px] text-muted">
            Until then the School page keeps {child}&rsquo;s last read.
          </p>
        </div>
      </Card>
    ),
  };
}

/** The check's steps (prototype `.steps`): a number, or a tick when done; the current is bold. */
function Steps({ items }: { items: ReadonlyArray<readonly [string, "ok" | "on" | ""]> }) {
  return (
    <ol className="mt-[18px] grid gap-3">
      {items.map(([text, state], i) => (
        <li
          key={text}
          className={`grid grid-cols-[28px_1fr] items-center gap-3 text-[15px] ${state === "on" ? "font-semibold text-ink" : "text-ink-2"}`}
        >
          <span
            aria-hidden
            className={`grid size-7 place-items-center rounded-full text-[13px] font-bold ${state === "ok" ? "bg-sky-ink text-white" : state === "on" ? "bg-brand text-white" : "bg-[#efede8] text-ink-2"}`}
          >
            {state === "ok" ? "✓" : i + 1}
          </span>
          <span>
            {text}
            {state === "ok" ? <span className="sr-only"> (done)</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}
