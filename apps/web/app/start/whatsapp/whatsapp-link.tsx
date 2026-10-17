"use client";

import { MessageCircle, Smartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  actionsClass,
  buttonClass,
  ChatBubble,
  ChatPreview,
  Notice,
  Waiting,
} from "../../_components/ui";
import { issueCode, type IssuedCode } from "../actions";
import { CopyButton } from "../../_components/copy-button";

const POLL_MS = 2500;

/**
 * The WhatsApp step's body: the prefilled message, "Open WhatsApp" and a quiet waiting state; on
 * larger screens a QR card sits beside it for scanning with a phone. Moves on by itself once the
 * gateway has linked the number. Errors: the code ran out (new code), the number is already
 * linked to someone else. `children` is the intro.
 */
export function WhatsAppLink({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState<"expired" | "taken" | null>(null);
  const started = useRef(false);

  const fetchCode = useCallback(() => {
    setFailed(false);
    setProblem(null);
    issueCode()
      .then(setIssued)
      .catch(() => setFailed(true));
  }, []);

  // Issue once per visit (the ref survives React's dev double-run of effects); a code is
  // single-use and issuing a new one retires the old one.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    fetchCode();
  }, [fetchCode]);

  // A code lives 15 minutes; quietly replace it just before it expires.
  useEffect(() => {
    if (!issued) return;
    const t = setTimeout(fetchCode, Math.max(1000, issued.expiresAt - Date.now() - 30_000));
    return () => clearTimeout(t);
  }, [issued, fetchCode]);

  // Wait for the gateway to bind the number.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetch("/api/onboarding/whatsapp-status", { cache: "no-store" });
        const body = (await res.json()) as { linked?: boolean; failure?: "expired" | "taken" };
        if (body.linked) return router.refresh();
        if (body.failure) setProblem(body.failure);
      } catch {
        // keep waiting
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [router]);

  return (
    <div className="grid flex-1 grid-cols-1 content-start md:grid-cols-[minmax(0,440px)_340px] md:content-center md:justify-between md:gap-x-16">
      <div className="flex flex-col">
        {children}

        {failed ? (
          <>
            <Notice role="alert" className="mt-8">
              We couldn&rsquo;t make your code. Please try again.
            </Notice>
            <div className={actionsClass}>
              <button className={buttonClass.primary} onClick={fetchCode}>
                Try again
              </button>
            </div>
          </>
        ) : (
          <>
            {problem && (
              <Notice role="alert" className="mt-6">
                {problem === "expired" ? (
                  <>
                    That code ran out before it arrived.{" "}
                    <button
                      className="font-medium underline underline-offset-4"
                      onClick={fetchCode}
                    >
                      New code
                    </button>
                  </>
                ) : (
                  "That number is already linked to another Otie account. Send the message from your own WhatsApp number."
                )}
              </Notice>
            )}
            <ChatPreview
              label="The message you'll send"
              subtitle="You'll send this message"
              className="mt-8"
            >
              {issued ? (
                <ChatBubble from="me">{issued.message}</ChatBubble>
              ) : (
                <div className="flex justify-end" aria-hidden>
                  <div className="h-9 w-60 animate-pulse rounded-xl rounded-tr-[4px] bg-wa-out" />
                </div>
              )}
            </ChatPreview>

            <div className={actionsClass}>
              <a
                href={issued?.link ?? "#"}
                target="_blank"
                rel="noopener noreferrer"
                aria-disabled={!issued}
                className={`${buttonClass.primary} ${issued ? "" : "pointer-events-none opacity-60"}`}
              >
                <MessageCircle aria-hidden className="size-5" />
                Open WhatsApp
              </a>
              <div className="mt-2 flex min-h-11 items-center justify-between gap-3">
                <Waiting className="min-w-0">Waiting for your message…</Waiting>
                {issued && (
                  <CopyButton text={issued.message} label="Copy" className="-mr-3 shrink-0" />
                )}
              </div>
            </div>
            <p className="mt-4 text-[13px] leading-relaxed text-muted">
              Otie only messages you after you message it. The code works once, for 15 minutes.{" "}
              <button
                className="font-medium text-ink underline underline-offset-4"
                onClick={fetchCode}
              >
                New code
              </button>
            </p>
          </>
        )}
      </div>

      {issued && !failed && (
        <aside
          aria-label="Scan with your phone"
          className="hidden self-center rounded-[20px] border border-line bg-white p-6 shadow-[0_1px_2px_rgb(0_0_0/0.03)] md:block"
        >
          <p className="flex items-center gap-2 text-[15px] font-medium">
            <Smartphone aria-hidden className="size-4 text-muted" />
            On a computer?
          </p>
          <p className="mt-1 text-[14px] leading-relaxed text-muted">
            Scan with your phone&rsquo;s camera to open WhatsApp with the message ready.
          </p>
          <div
            className="mx-auto mt-5 aspect-square w-full max-w-[220px] rounded-xl border border-line p-3 [&>svg]:size-full"
            role="img"
            aria-label="QR code that opens WhatsApp with your message"
            dangerouslySetInnerHTML={{ __html: issued.qrSvg }}
          />
        </aside>
      )}
    </div>
  );
}
