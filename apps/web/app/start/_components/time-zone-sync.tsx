"use client";

import { useEffect } from "react";
import { syncTimeZone } from "../actions";

const SENT = "otie-tz-sent";

/**
 * Tells Otie the browser's time zone, so "remind me at 6" means 6 where the person is: on every
 * sign-up step and app page, once per browser session. Otherwise someone who skipped the two
 * setup steps that used to send it stayed on the Singapore default. Never overrides a zone they
 * set themselves (the server checks).
 */
export function TimeZoneSync() {
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone) return;
    try {
      if (sessionStorage.getItem(SENT) === zone) return;
    } catch {
      // Storage blocked: send anyway.
    }
    // Remembered only once saved: before sign-in there is no one to save it for yet.
    void syncTimeZone(zone)
      .then((saved) => {
        if (saved) sessionStorage.setItem(SENT, zone);
      })
      .catch(() => undefined);
  }, []);
  return null;
}
