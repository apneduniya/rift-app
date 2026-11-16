"use client";

import { useEffect } from "react";
import { warmPlan } from "../actions";

/**
 * Starts the family's box once, in the background, when the AI step opens, so Connect's sign-in
 * link comes quickly instead of waiting for a brand-new box to start (OT-110). Renders nothing.
 */
export function WarmBox() {
  useEffect(() => {
    warmPlan().catch(() => undefined);
  }, []);
  return null;
}
