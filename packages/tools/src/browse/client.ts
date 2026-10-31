import type { BrowseResult, BrowseStep } from "@rift/vault";

/**
 * Why a session couldn't be had, on top of the runner's own errors (ADR-0033): the person isn't a
 * parent, the family is closed, today's limit is used, every browser is busy, or browsing is off.
 */
export type BrowseRefusal = "not_allowed" | "closed" | "limit" | "busy" | "unavailable";

export type BrowseOutcome =
  BrowseResult | { ok: false; error: BrowseRefusal; detail?: string | undefined };

/**
 * Otie's browser for bookings (ADR-0033), one session per person, run by the toolhost in a browser
 * VM. `open` starts a session when there is none; every other step needs one.
 */
export interface BrowseClient {
  step(userId: string, step: BrowseStep): Promise<BrowseOutcome>;
  close(userId: string): Promise<void>;
}
