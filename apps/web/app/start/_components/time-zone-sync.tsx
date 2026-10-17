"use client";

import { useEffect } from "react";
import { syncTimeZone } from "../actions";

/**
 * Tells Rift the browser's time zone once during setup, so "remind me at 6" means 6 where the
 * person is. Never overrides a zone they set themselves (the server checks).
 */
export function TimeZoneSync() {
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) void syncTimeZone(zone).catch(() => undefined);
  }, []);
  return null;
}
