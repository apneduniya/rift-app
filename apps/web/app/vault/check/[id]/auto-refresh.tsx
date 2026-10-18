"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reloads the check's state every few seconds while it waits, so the page says when it's done. */
export function AutoRefresh({ everyMs = 4000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(t);
  }, [router, everyMs]);
  return null;
}
