import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { CopyButton } from "../../_components/copy-button";
import { buttonClass, Waiting } from "../../_components/ui";

/** ChatGPT's own settings page, on its Security tab (where the device-code switch lives). */
export const CHATGPT_SECURITY_URL = "https://chatgpt.com/#settings/Security";

/** The switch's label in ChatGPT, word for word, so people can find it. */
export const CHATGPT_SWITCH = "Enable device code authorization for Codex";

/**
 * ChatGPT's sign-in with a code (Codex `--device-auth`, ADR-0016), as picture steps: people
 * couldn't find "code sign-in" in ChatGPT, so each step names the exact place and label and
 * shows a small drawing of the screen. The drawings are ours (no OpenAI artwork) and hidden from
 * screen readers: the step text says everything they show.
 */
export function ChatGptSteps({ url, userCode }: { url: string; userCode: string | null }) {
  const code = userCode ?? "";
  return (
    <div className="mt-4 rounded-xl bg-subtle p-4">
      <ol className="space-y-6">
        <Step n={1} title="Turn on sign-in with a code (once)">
          <p>
            In ChatGPT, open <b className="font-semibold">Settings</b>, then{" "}
            <b className="font-semibold">Security</b>, and switch on{" "}
            <b className="font-semibold">{CHATGPT_SWITCH}</b>.
          </p>
          <SecurityPicture />
          <a
            href={CHATGPT_SECURITY_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonClass.secondary} mt-3`}
          >
            ChatGPT settings
            <ExternalLink aria-hidden className="size-4 text-muted" />
          </a>
          <p className="mt-2 text-[13px] text-muted">
            Can&rsquo;t see it in the ChatGPT app? Use chatgpt.com in your browser. On a work or
            school ChatGPT account, the admin has to allow it first.
          </p>
        </Step>

        <Step n={2} title="Copy your code">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-line bg-white py-2 pr-1 pl-4">
            <span
              className="min-w-0 font-mono text-lg font-medium tracking-[0.08em] whitespace-nowrap tabular-nums tab:text-xl tab:tracking-[0.12em]"
              aria-label="Your code"
            >
              {code}
            </span>
            <CopyButton text={code} />
          </div>
        </Step>

        <Step n={3} title="Paste it on OpenAI’s page">
          <p>Sign in to ChatGPT there if it asks, paste the code, and allow access.</p>
          <CodePagePicture code={code} />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonClass.secondary} mt-3`}
          >
            Open OpenAI&rsquo;s page
            <ExternalLink aria-hidden className="size-4 text-muted" />
          </a>
        </Step>

        <Step n={4} title="Come back here">
          <p>This page moves on by itself once ChatGPT says yes. The code works for 10 minutes.</p>
          <Waiting className="mt-3">Waiting for you to approve…</Waiting>
        </Step>
      </ol>
    </div>
  );
}

/** The number beside the title; on phones the content runs full width under it, so codes and buttons fit. */
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="text-[15px] leading-relaxed">
      <div className="flex gap-3">
        <span
          aria-hidden
          className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-sky-bg text-[13px] font-semibold text-sky-ink tabular-nums"
        >
          {n}
        </span>
        <p className="min-w-0 flex-1 font-semibold">{title}</p>
      </div>
      <div className="mt-1 text-ink-2 tab:pl-9">{children}</div>
    </li>
  );
}

/** A browser-ish frame with an address line, around a drawn screen. */
function Screen({ address, children }: { address: string; children: ReactNode }) {
  return (
    <figure
      aria-hidden
      className="mt-3 overflow-hidden rounded-xl border border-line bg-white shadow-card select-none"
    >
      <div className="flex items-center gap-2 border-b border-hairline bg-paper px-3 py-1.5">
        <span className="flex gap-1">
          <span className="size-1.5 rounded-full bg-line-strong" />
          <span className="size-1.5 rounded-full bg-line-strong" />
          <span className="size-1.5 rounded-full bg-line-strong" />
        </span>
        <span className="w-0 flex-1 truncate rounded-md bg-white px-2 py-0.5 text-center text-[11px] text-muted">
          {address}
        </span>
      </div>
      <div className="p-3">{children}</div>
    </figure>
  );
}

/** ChatGPT → Settings → Security, with the device-code switch on. */
function SecurityPicture() {
  return (
    <Screen address="chatgpt.com › Settings › Security">
      <p className="text-[13px] font-semibold text-ink">Settings</p>
      <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-muted">
        <span className="rounded-md px-2 py-1">General</span>
        <span className="rounded-md bg-sky-bg px-2 py-1 font-semibold text-sky-ink">Security</span>
      </div>
      <div className="mt-2 flex items-center gap-3 rounded-lg border-2 border-sky bg-sky-bg/40 px-3 py-2">
        <span className="min-w-0 flex-1 text-[12px] leading-snug font-medium text-ink">
          {CHATGPT_SWITCH}
        </span>
        <span className="relative block h-5 w-[34px] shrink-0 rounded-full bg-focus">
          <span className="absolute top-[2px] left-[16px] size-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)]" />
        </span>
      </div>
      <p className="mt-1.5 text-right text-[11px] font-semibold text-sky-ink">Switch this on</p>
    </Screen>
  );
}

/** OpenAI's device page with the person's own code typed in. */
function CodePagePicture({ code }: { code: string }) {
  return (
    <Screen address="auth.openai.com › codex › device">
      <p className="text-center text-[13px] font-semibold text-ink">Enter your code</p>
      <div className="mx-auto mt-2 max-w-[220px] rounded-lg border-2 border-sky px-3 py-1.5 text-center font-mono text-[14px] tracking-[0.12em] text-ink">
        {code || "XXXX-XXXXX"}
      </div>
      <div className="mx-auto mt-2 max-w-[220px] rounded-full bg-ink py-1.5 text-center text-[12px] font-semibold text-white">
        Continue
      </div>
    </Screen>
  );
}
