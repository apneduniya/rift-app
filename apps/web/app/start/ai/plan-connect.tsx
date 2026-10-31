"use client";

import { ExternalLink, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState, useTransition } from "react";
import type { Provider } from "@/lib/box";
import { buttonClass, inputClass, Notice, Steps, Waiting } from "../../_components/ui";
import { CopyButton } from "../../_components/copy-button";
import type { StartResult } from "@/lib/plan";
import { devConnectPlan, startPlan, submitPlanCode } from "../actions";

type Phase =
  | { kind: "idle" }
  | { kind: "starting"; since: number }
  | { kind: "signing_in"; url: string; userCode: string | null; startedAt: number }
  | { kind: "expired" }
  | { kind: "unavailable" };

/** The sign-in attempt expires after 10 minutes (ADR-0016 §3). */
const ATTEMPT_MS = 10 * 60_000;
const POLL_MS = 2500;
/**
 * Getting the sign-in page can mean starting the family's box (up to the server's 5 minutes).
 * Past that the answer isn't coming (the request died), so the row offers "Try again".
 */
const START_MS = 5 * 60_000;

const NAMES: Record<Provider, string> = { claude: "Claude", codex: "ChatGPT" };

/**
 * One provider's row on step 2: the provider's identity (`children`), a trailing
 * Connect / Connecting… state, and the sign-in steps underneath once started. The sign-in is
 * the CLI's own, in the user's box (Claude: provider page + paste the code; OpenAI: device
 * code), polled until signed in.
 */
/**
 * How a row talks to the server. Onboarding uses the session (defaults); the reconnect page passes
 * Server Actions bound to the signed link from chat.
 */
export interface PlanConnectActions {
  start: (provider: Provider) => Promise<StartResult>;
  submitCode: (code: FormDataEntryValue | null) => Promise<{ ok: boolean }>;
  status: (provider: Provider) => Promise<{ kind: string; planType?: string }>;
  ineligibleHref: (provider: Provider, planType: string) => string;
}

const ONBOARDING: PlanConnectActions = {
  start: (provider) => startPlan(provider),
  submitCode: (code) => submitPlanCode(code),
  status: async (provider) => {
    const res = await fetch(`/api/onboarding/plan-status?provider=${provider}`, {
      cache: "no-store",
    });
    return (await res.json()) as { kind: string; planType?: string };
  },
  ineligibleHref: (provider, planType) =>
    `/start/ai?ineligible=${encodeURIComponent(planType || "free")}&provider=${provider}`,
};

export function PlanConnect({
  provider,
  children,
  actions = ONBOARDING,
}: {
  provider: Provider;
  children: ReactNode;
  actions?: PlanConnectActions;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [pending, startTransition] = useTransition();
  const name = NAMES[provider];
  const ineligible = (planType: string) =>
    router.replace(actions.ineligibleHref(provider, planType));

  // A start whose answer never came (the server gave up, or the request was cut) can be retried.
  useEffect(() => {
    if (phase.kind !== "starting") return;
    const timer = setTimeout(
      () => setPhase({ kind: "unavailable" }),
      Math.max(0, phase.since + START_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [phase]);

  // Poll the box until the CLI reports signed in.
  useEffect(() => {
    if (phase.kind !== "signing_in") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() - phase.startedAt > ATTEMPT_MS) return setPhase({ kind: "expired" });
      try {
        const body = await actions.status(provider);
        if (body.kind === "connected" || body.kind === "moved_on") return router.refresh();
        if (body.kind === "ineligible") return ineligible(body.planType ?? "");
        if (body.kind === "unavailable") return setPhase({ kind: "unavailable" });
      } catch {
        // Network blip: keep waiting.
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [phase, provider, router, actions]);

  // No tab is opened before the server answers: on a phone that tab takes the foreground, the
  // browser pauses this page and cuts its request, and the box start stops half done. The user
  // stays here until the provider's page is ready, then opens it with their own tap.
  const start = () => {
    setCodeSent(false);
    setCodeError(null);
    setPhase({ kind: "starting", since: Date.now() });
    startTransition(async () => {
      const r = await actions.start(provider);
      if (r.kind === "connected") return router.refresh();
      if (r.kind === "ineligible") return ineligible(r.planType);
      if (r.kind === "unavailable") return setPhase({ kind: "unavailable" });
      setPhase({ kind: "signing_in", url: r.url, userCode: r.userCode, startedAt: Date.now() });
    });
  };

  const sendCode = (formData: FormData) => {
    setCodeError(null);
    startTransition(async () => {
      const r = await actions.submitCode(formData.get("code"));
      if (r.ok) setCodeSent(true);
      else setCodeError("That code didn't work. Copy it again from Claude's page, or start again.");
    });
  };

  const busy = phase.kind === "starting" || phase.kind === "signing_in";
  const failed = phase.kind === "unavailable" || phase.kind === "expired";

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        {children}
        {busy ? (
          <span className="inline-flex min-h-10 shrink-0 items-center gap-1.5 px-1 text-[15px] font-medium text-muted">
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
            Connecting…
          </span>
        ) : (
          <button
            type="button"
            className={buttonClass.small}
            onClick={start}
            disabled={pending}
            aria-label={`${failed ? "Try again with" : "Connect"} ${name}`}
          >
            {failed ? "Try again" : "Connect"}
          </button>
        )}
      </div>
      <p aria-live="polite" className="mt-2 text-[14px] text-muted empty:hidden">
        {phase.kind === "starting"
          ? `Getting ${name}'s sign-in ready. It can take a minute; keep this page open.`
          : ""}
      </p>

      {failed && (
        <Notice role="alert" className="mt-4">
          {phase.kind === "unavailable"
            ? "We can't reach your Otie workspace right now. Try again in a few minutes."
            : "That sign-in took too long and expired. No problem, just try again."}
        </Notice>
      )}

      {phase.kind === "signing_in" && provider === "codex" && (
        <div className="mt-4 rounded-xl bg-subtle p-4">
          <Steps
            items={[
              <>
                In ChatGPT, allow sign-in with a code:{" "}
                <span className="font-medium">Settings → Security</span>, then turn on code sign-in.
              </>,
              <>Open OpenAI&rsquo;s page and enter this code:</>,
            ]}
          />
          <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-line bg-white py-2 pr-1 pl-4">
            <span
              className="font-mono text-xl font-medium tracking-[0.12em] tabular-nums"
              aria-label="Your code"
            >
              {phase.userCode}
            </span>
            <CopyButton text={phase.userCode ?? ""} />
          </div>
          <a
            href={phase.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonClass.secondary} mt-3`}
          >
            Open OpenAI&rsquo;s page
            <ExternalLink aria-hidden className="size-4 text-muted" />
          </a>
          <Waiting className="mt-4">Waiting for you to approve…</Waiting>
        </div>
      )}

      {phase.kind === "signing_in" && provider === "claude" && (
        <div className="mt-4 rounded-xl bg-subtle p-4">
          <Steps
            items={[
              <>Open Claude&rsquo;s page and sign in.</>,
              <>Claude shows you a code. Copy it, come back here and paste it.</>,
            ]}
          />
          <a
            href={phase.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonClass.secondary} mt-3`}
          >
            Open Claude&rsquo;s page
            <ExternalLink aria-hidden className="size-4 text-muted" />
          </a>
          <form action={sendCode} className="mt-4">
            <label htmlFor="claude-code" className="sr-only">
              Code from Claude
            </label>
            <div className="flex gap-2">
              <input
                id="claude-code"
                name="code"
                autoComplete="one-time-code"
                autoCapitalize="off"
                spellCheck={false}
                required
                disabled={codeSent}
                placeholder="Paste the code from Claude"
                className={`${inputClass} min-w-0 flex-1 font-mono text-base`}
                aria-invalid={codeError ? true : undefined}
                aria-describedby="claude-code-error"
              />
              {!codeSent && (
                <button
                  className={`${buttonClass.primary} w-auto! shrink-0 px-4`}
                  disabled={pending}
                  aria-label="Send code to Claude"
                >
                  {pending ? "Sending…" : "Send"}
                </button>
              )}
            </div>
            <p
              id="claude-code-error"
              aria-live="polite"
              className="mt-2 text-sm text-danger empty:hidden"
            >
              {codeError}
            </p>
            {codeSent && <Waiting className="mt-3">Checking with Claude…</Waiting>}
          </form>
        </div>
      )}
    </>
  );
}

/** Development shortcut: mark the plan connected without a real sign-in. */
export function DevConnect({ provider }: { provider: Provider }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      className="min-h-8 rounded-md px-1.5 font-medium text-brand underline-offset-4 hover:underline disabled:opacity-60"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await devConnectPlan(provider);
          router.refresh();
        })
      }
    >
      {NAMES[provider]} already connected
    </button>
  );
}
