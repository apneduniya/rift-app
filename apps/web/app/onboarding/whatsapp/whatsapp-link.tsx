"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bubble, buttonClass } from "../../_components/ui";
import { issueCode, type IssuedCode } from "../actions";
import { CopyButton } from "../../_components/copy-button";

const POLL_MS = 2500;

export function WhatsAppLink() {
  const router = useRouter();
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  const fetchCode = useCallback(() => {
    setFailed(false);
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
        const body = (await res.json()) as { linked?: boolean };
        if (body.linked) return router.replace("/onboarding/done");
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

  if (failed) {
    return (
      <div className="mt-6" role="alert">
        <p className="rounded-2xl bg-warn-bg p-4 text-base">
          We couldn&rsquo;t make your code. Please try again.
        </p>
        <button className={`${buttonClass.primary} mt-6`} onClick={fetchCode}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="mt-6 flex flex-1 flex-col">
      <div className="rounded-2xl border border-line bg-white/90 p-4 backdrop-blur-sm">
        <p className="mb-3 text-sm font-medium text-muted">You&rsquo;ll send</p>
        {issued ? (
          <Bubble from="me">{issued.message}</Bubble>
        ) : (
          <div className="ml-auto h-10 w-56 animate-pulse rounded-[20px] bg-brand/20" />
        )}
      </div>

      {issued && (
        <div className="mt-6 hidden items-center gap-5 rounded-2xl border border-line bg-white p-4 md:flex">
          <div
            className="size-32 shrink-0 [&>svg]:size-full"
            role="img"
            aria-label="QR code that opens WhatsApp with your message"
            dangerouslySetInnerHTML={{ __html: issued.qrSvg }}
          />
          <p className="text-[15px] text-muted">
            On a computer? Scan this with your phone&rsquo;s camera to open WhatsApp, or use the
            button to open WhatsApp Web.
          </p>
        </div>
      )}

      <div className="mt-auto pt-8">
        <a
          href={issued?.link ?? "#"}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={!issued}
          className={`${buttonClass.primary} ${issued ? "" : "pointer-events-none opacity-60"}`}
        >
          Open WhatsApp
        </a>
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-[15px] text-muted" role="status">
            <span aria-hidden className="rift-dot size-2 rounded-full bg-brand" />
            Waiting for your message…
          </p>
          {issued && <CopyButton text={issued.message} label="Copy message" />}
        </div>
        <p className="mt-4 text-sm text-muted">
          Rift only messages you after you message it. The code works once, for 15 minutes.
        </p>
      </div>
    </div>
  );
}
