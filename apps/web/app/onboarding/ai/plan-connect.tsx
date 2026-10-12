"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { Provider } from "@/lib/box";
import { buttonClass, inputClass, Steps } from "../../_components/ui";
import { CopyButton } from "../../_components/copy-button";
import { devConnectPlan, startPlan, submitPlanCode } from "../actions";

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "signing_in"; url: string; userCode: string | null; startedAt: number }
  | { kind: "expired" }
  | { kind: "unavailable" };

/** The sign-in attempt expires after 10 minutes (ADR-0016 §3). */
const ATTEMPT_MS = 10 * 60_000;
const POLL_MS = 2500;

/**
 * One provider's sign-in, inside its card on step 2: the CLI's own sign-in in the user's box
 * (Claude: provider page + paste the code; OpenAI: device code), polled until signed in.
 */
export function PlanConnect({ provider, fakePlan }: { provider: Provider; fakePlan: boolean }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [pending, startTransition] = useTransition();
  const popup = useRef<Window | null>(null);
  const name = provider === "claude" ? "Claude" : "ChatGPT";
  const ineligible = (planType: string) =>
    router.replace(
      `/onboarding/ai?ineligible=${encodeURIComponent(planType || "free")}&provider=${provider}`,
    );

  // Poll the box until the CLI reports signed in.
  useEffect(() => {
    if (phase.kind !== "signing_in") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() - phase.startedAt > ATTEMPT_MS) return setPhase({ kind: "expired" });
      try {
        const res = await fetch(`/api/onboarding/plan-status?provider=${provider}`, {
          cache: "no-store",
        });
        const body = (await res.json()) as { kind: string; planType?: string };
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
  }, [phase, provider, router]);

  const start = () => {
    // Open the tab synchronously (popup blockers), then point it at the provider's page.
    popup.current = provider === "claude" ? window.open("about:blank", "_blank") : null;
    setCodeSent(false);
    setCodeError(null);
    setPhase({ kind: "starting" });
    startTransition(async () => {
      const r = await startPlan(provider);
      if (r.kind !== "started") popup.current?.close();
      if (r.kind === "connected") return router.refresh();
      if (r.kind === "ineligible") return ineligible(r.planType);
      if (r.kind === "unavailable") return setPhase({ kind: "unavailable" });
      if (popup.current) {
        popup.current.opener = null;
        popup.current.location.href = r.url;
      }
      setPhase({ kind: "signing_in", url: r.url, userCode: r.userCode, startedAt: Date.now() });
    });
  };

  const sendCode = (formData: FormData) => {
    setCodeError(null);
    startTransition(async () => {
      const r = await submitPlanCode(formData.get("code"));
      if (r.ok) setCodeSent(true);
      else setCodeError("That code didn't work. Copy it again from Claude's page, or start again.");
    });
  };

  if (phase.kind === "unavailable" || phase.kind === "expired") {
    return (
      <div className="mt-4" role="alert">
        <p className="rounded-xl bg-warn-bg p-3 text-[15px]">
          {phase.kind === "unavailable"
            ? "We can't reach your Rift workspace right now. Try again in a few minutes."
            : "That sign-in took too long and has expired. No problem, start again."}
        </p>
        <button className={`${buttonClass.secondary} mt-3`} onClick={start}>
          Start again
        </button>
        {fakePlan && <DevConnect provider={provider} />}
      </div>
    );
  }

  if (phase.kind === "signing_in" && provider === "codex") {
    return (
      <div className="mt-4">
        <Steps
          items={[
            <>
              In ChatGPT, allow sign-in with a code:{" "}
              <b className="font-medium">Settings → Security</b> → turn on code sign-in.
            </>,
            <>Open OpenAI&rsquo;s page and enter this code:</>,
          ]}
        />
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-line bg-white p-3">
          <span className="font-mono text-2xl font-medium tracking-[0.12em]" aria-label="Your code">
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
        </a>
        <Waiting>Waiting for you to approve…</Waiting>
      </div>
    );
  }

  if (phase.kind === "signing_in") {
    return (
      <div className="mt-4">
        <p className="text-[15px]">
          Sign in on Claude&rsquo;s page (it opened in a new tab). Claude shows you a code: copy it
          and paste it here.
        </p>
        <form action={sendCode} className="mt-3">
          <label htmlFor="claude-code" className="block text-[15px] font-medium">
            Code from Claude
          </label>
          <input
            id="claude-code"
            name="code"
            autoComplete="one-time-code"
            autoCapitalize="off"
            spellCheck={false}
            required
            disabled={codeSent}
            className={`${inputClass} mt-1.5 font-mono`}
            aria-describedby="claude-code-error"
          />
          <p id="claude-code-error" aria-live="polite" className="mt-1 text-sm text-danger">
            {codeError}
          </p>
          {codeSent ? (
            <Waiting>Checking with Claude…</Waiting>
          ) : (
            <button className={`${buttonClass.secondary} mt-2`} disabled={pending}>
              {pending ? "Sending…" : "Connect"}
            </button>
          )}
        </form>
        <a
          href={phase.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`${buttonClass.quiet} mt-1 -ml-3`}
        >
          Open Claude&rsquo;s sign-in page again
        </a>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <button className={buttonClass.secondary} onClick={start} disabled={pending}>
        {phase.kind === "starting" ? "Opening…" : `Connect ${name}`}
      </button>
      {fakePlan && <DevConnect provider={provider} />}
      <span className="sr-only" aria-live="polite">
        {phase.kind === "starting" ? `Starting ${name} sign-in` : ""}
      </span>
    </div>
  );
}

function DevConnect({ provider }: { provider: Provider }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      className={`${buttonClass.quiet} mt-1 w-full text-sm`}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await devConnectPlan(provider);
          router.refresh();
        })
      }
    >
      Dev: I&rsquo;m already connected
    </button>
  );
}

function Waiting({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-3 flex items-center gap-2 text-[15px] text-muted" role="status">
      <span aria-hidden className="rift-dot size-2 rounded-full bg-brand" />
      {children}
    </p>
  );
}
