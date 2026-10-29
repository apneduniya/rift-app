"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { buttonClass } from "../../../_components/ui";
import { refreshWeek } from "../actions";

/** How long the page keeps checking for a read before it leaves it to the next visit. */
const LIVE_FOR_MS = 3 * 60_000;
const EVERY_MS = 5000;

/**
 * While a read is asked for or running, the page reloads its data every few seconds, so what
 * Otie just added, or a calendar just connected, shows up without anyone pressing anything. It
 * stops when the read lands (the server says it is no longer refreshing) or after three minutes.
 * One reload at a time: a new one never cuts off the last, which could leave its database
 * transaction open on the server.
 */
export function LiveRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  const [loading, startLoading] = useTransition();
  const busy = useRef(false);
  busy.current = loading;
  useEffect(() => {
    if (!active) return;
    const until = Date.now() + LIVE_FOR_MS;
    const t = setInterval(() => {
      if (Date.now() > until) clearInterval(t);
      else if (document.visibilityState === "visible" && !busy.current)
        startLoading(() => router.refresh());
    }, EVERY_MS);
    return () => clearInterval(t);
  }, [active, router]);
  return null;
}

function Button({ refreshing }: { refreshing: boolean }) {
  const { pending } = useFormStatus();
  const busy = pending || refreshing;
  return (
    <button type="submit" className={buttonClass.small} disabled={pending} aria-busy={busy}>
      <RefreshCw aria-hidden className={`size-4 ${busy ? "motion-safe:animate-spin" : ""}`} />
      {busy ? "Refreshing…" : "Refresh"}
    </button>
  );
}

/** "Refresh": asks for a read now; it spins while the read runs. */
export function RefreshButton({ refreshing }: { refreshing: boolean }) {
  return (
    <form action={refreshWeek}>
      <Button refreshing={refreshing} />
    </form>
  );
}
